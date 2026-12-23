// Decimate the Tripo Pusher sculpt to 300k triangles and skin it to the
// existing Mixamo armature (same bones, same clips). Bind pose is the sculpt's
// arms-down stance; node rest + animation curves stay the Mixamo T-pose.
import fs from "fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { MeshoptSimplifier } from "meshoptimizer";

globalThis.self = globalThis;
if (typeof globalThis.FileReader === "undefined") {
  globalThis.FileReader = class {
    readAsArrayBuffer(blob) {
      blob.arrayBuffer().then((ab) => {
        this.result = ab;
        this.onloadend?.();
      });
    }
    readAsDataURL(blob) {
      blob.arrayBuffer().then((ab) => {
        this.result = "data:application/octet-stream;base64," + Buffer.from(ab).toString("base64");
        this.onloadend?.();
      });
    }
  };
}
THREE.ImageLoader.prototype.load = function (url, onLoad) {
  if (onLoad) onLoad({ width: 1, height: 1 });
  return { abort() {} };
};

function parseGlb(path) {
  const buf = fs.readFileSync(path);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 12;
  let json;
  let bin;
  while (off < buf.length) {
    const clen = dv.getUint32(off, true);
    const ctype = buf.toString("utf8", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + clen);
    if (ctype === "JSON") json = JSON.parse(data.toString("utf8"));
    else bin = data;
    off += 8 + clen;
  }
  return { json, bin };
}

function readVec3(json, bin, idx) {
  const a = json.accessors[idx];
  const bv = json.bufferViews[a.bufferView];
  const start = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const stride = bv.byteStride || 12;
  const out = new Float32Array(a.count * 3);
  for (let i = 0; i < a.count; i++) {
    out[i * 3] = bin.readFloatLE(start + i * stride);
    out[i * 3 + 1] = bin.readFloatLE(start + i * stride + 4);
    out[i * 3 + 2] = bin.readFloatLE(start + i * stride + 8);
  }
  return out;
}

function readIdx(json, bin, idx) {
  const a = json.accessors[idx];
  const bv = json.bufferViews[a.bufferView];
  const start = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const out = new Uint32Array(a.count);
  for (let i = 0; i < a.count; i++) out[i] = bin.readUInt32LE(start + i * 4);
  return out;
}

function loadGltf(path) {
  const buf = fs.readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const loader = new GLTFLoader();
  return new Promise((resolve, reject) => loader.parse(ab, "", resolve, reject));
}

function segDist(px, py, pz, ax, ay, az, bx, by, bz) {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const ab2 = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (ab2 > 1e-10) t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / ab2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const dx = px - (ax + abx * t);
  const dy = py - (ay + aby * t);
  const dz = pz - (az + abz * t);
  return dx * dx + dy * dy + dz * dz;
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
  const max = l1 + l2 - 1e-4;
  const min = Math.abs(l1 - l2) + 1e-4;
  if (d < 1e-6) return { reach: 0, l1, l2 };
  dir.multiplyScalar(1 / d);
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
  return { reach: got.distanceTo(target), l1, l2, straight: clamped / (l1 + l2) };
}

const TARGET_TRIS = 300_000;

console.log("reading sculpt");
const src = parseGlb("/workspace/attachments/Pusher S redone.glb");
const prim = src.json.meshes[0].primitives[0];
const positions = readVec3(src.json, src.bin, prim.attributes.POSITION);
let indices = readIdx(src.json, src.bin, prim.indices);
console.log("src tris", indices.length / 3, "verts", positions.length / 3);

// already at the 300k budget; don't chew the silhouette down further
if (indices.length / 3 > TARGET_TRIS * 1.02) {
  await MeshoptSimplifier.ready;
  let error = 1;
  let outIdx = indices;
  for (const e of [0.01, 0.02, 0.05, 0.08, 0.12, 0.2]) {
    const [idx, err] = MeshoptSimplifier.simplify(indices, positions, 3, TARGET_TRIS * 3, e, ["Regularize"]);
    outIdx = idx;
    error = err;
    console.log("simplify error budget", e, "tris", idx.length / 3, "achievedErr", err.toFixed(5));
    if (idx.length / 3 <= TARGET_TRIS * 1.02) break;
  }
  indices = outIdx;
  console.log("simplified err", error.toFixed(5));
}

// compact
const remap = new Int32Array(positions.length / 3).fill(-1);
let nv = 0;
for (let i = 0; i < indices.length; i++) if (remap[indices[i]] < 0) remap[indices[i]] = nv++;
const pos = new Float32Array(nv * 3);
for (let i = 0; i < remap.length; i++) {
  const r = remap[i];
  if (r < 0) continue;
  pos[r * 3] = positions[i * 3];
  pos[r * 3 + 1] = positions[i * 3 + 1];
  pos[r * 3 + 2] = positions[i * 3 + 2];
}
for (let i = 0; i < indices.length; i++) indices[i] = remap[indices[i]];
console.log("compact verts", nv, "tris", indices.length / 3);

// fists: the blobs sticking out at hip height. Centroid, not the outermost vertex.
function blob(pred) {
  let sx = 0, sy = 0, sz = 0, c = 0;
  for (let i = 0; i < nv; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (!pred(x, y, z)) continue;
    sx += x; sy += y; sz += z; c++;
  }
  return c ? { c, v: new THREE.Vector3(sx / c, sy / c, sz / c) } : null;
}
const fistL = (blob((x, y) => x > 0.145 && y > 0.35 && y < 0.58) || { v: new THREE.Vector3(0.16, 0.45, 0.03), c: 0 }).v;
const fistR = (blob((x, y) => x < -0.145 && y > 0.35 && y < 0.58) || { v: new THREE.Vector3(-0.16, 0.45, 0.03), c: 0 }).v;
console.log("fistL", fistL.toArray().map((v) => v.toFixed(3)).join(","), "fistR", fistR.toArray().map((v) => v.toFixed(3)).join(","));

console.log("loading rig");
const gltf = await loadGltf("/workspace/public/models/pusher.glb");
const armature = gltf.scene.getObjectByName("Armature");
armature.updateMatrixWorld(true);
let donor = null;
armature.traverse((o) => {
  if (!donor && o.isSkinnedMesh) donor = o;
});
const skeleton = donor.skeleton;
const boneByName = new Map(skeleton.bones.map((b, i) => [b.name, i]));
const restQ = skeleton.bones.map((b) => b.quaternion.clone());

const leftArm = armature.getObjectByName("LeftArm");
const leftFore = armature.getObjectByName("LeftForeArm");
const leftHand = armature.getObjectByName("LeftHand");
const armLen = leftArm.getWorldPosition(new THREE.Vector3()).distanceTo(leftHand.getWorldPosition(new THREE.Vector3()));
const shoulder = leftArm.getWorldPosition(new THREE.Vector3());
console.log("arm length", armLen.toFixed(3), "shoulder", shoulder.toArray().map((v) => v.toFixed(3)).join(","));

// torso z (unscaled) so the chest sits on the spine
let zs = 0;
let zn = 0;
for (let i = 0; i < nv; i += 4) {
  const x = pos[i * 3];
  const y = pos[i * 3 + 1];
  const z = pos[i * 3 + 2];
  if (y > 0.35 && y < 0.6 && Math.abs(x) < 0.05) {
    zs += z;
    zn++;
  }
}
const torsoZ = zn ? zs / zn : 0.04;
console.log("torsoZ", torsoZ.toFixed(3));

// sculpt fists (model space)
console.log("using detected fists");
let best = null;
for (let s = 1.55; s <= 2.15; s += 0.01) {
  const tz = -torsoZ * s;
  const p = new THREE.Vector3(fistL.x * s, fistL.y * s, fistL.z * s + tz);
  const d = p.distanceTo(shoulder);
  const reach = d / armLen;
  // pelvis ~0.50, neck ~0.74 in sculpt space
  const hipErr = Math.abs(0.5 * s - 0.88);
  const neckErr = Math.abs(0.74 * s - 1.36);
  const reachErr = reach > 0.99 ? (reach - 0.99) * 4 : Math.abs(reach - 0.93);
  const score = reachErr + hipErr * 0.35 + neckErr * 0.45;
  if (!best || score < best.score) best = { s, tz, reach, score, d };
}
console.log("scale", best.s.toFixed(3), "tz", best.tz.toFixed(3), "reach", best.reach.toFixed(3), "dist", best.d.toFixed(3));
const s = best.s;
const tz = best.tz;
for (let i = 0; i < nv; i++) {
  pos[i * 3] *= s;
  pos[i * 3 + 1] *= s;
  pos[i * 3 + 2] = pos[i * 3 + 2] * s + tz;
}

const targetL = new THREE.Vector3(fistL.x * s, fistL.y * s, fistL.z * s + tz);
const targetR = new THREE.Vector3(fistR.x * s, fistR.y * s, fistR.z * s + tz);
const poleL = new THREE.Vector3(0.35, -0.15, -1);
const poleR = new THREE.Vector3(-0.35, -0.15, -1);
const resL = poseArm(leftArm, leftFore, leftHand, targetL, poleL);
const resR = poseArm(
  armature.getObjectByName("RightArm"),
  armature.getObjectByName("RightForeArm"),
  armature.getObjectByName("RightHand"),
  targetR,
  poleR,
);
console.log("ik L miss", resL.reach.toFixed(4), "straight", resL.straight.toFixed(2), "R miss", resR.reach.toFixed(4));
armature.updateMatrixWorld(true);
skeleton.calculateInverses();
const inverses = skeleton.boneInverses.map((m) => m.clone());

// posed bone segments for weights
const chains = [
  ["Hips", "Spine"],
  ["Spine", "Spine1"],
  ["Spine1", "Spine2"],
  ["Spine2", "Neck"],
  ["Neck", "Head"],
  ["Head", "HeadTop_End"],
  ["LeftShoulder", "LeftArm"],
  ["LeftArm", "LeftForeArm"],
  ["LeftForeArm", "LeftHand"],
  ["RightShoulder", "RightArm"],
  ["RightArm", "RightForeArm"],
  ["RightForeArm", "RightHand"],
  ["LeftUpLeg", "LeftLeg"],
  ["LeftLeg", "LeftFoot"],
  ["LeftFoot", "LeftToeBase"],
  ["LeftToeBase", "LeftToe_End"],
  ["RightUpLeg", "RightLeg"],
  ["RightLeg", "RightFoot"],
  ["RightFoot", "RightToeBase"],
  ["RightToeBase", "RightToe_End"],
];
const wp = (name) => armature.getObjectByName(name).getWorldPosition(new THREE.Vector3());
const segs = chains.map(([a, b]) => {
  const A = wp(a);
  const B = wp(b);
  return { name: a, index: boneByName.get(a), ax: A.x, ay: A.y, az: A.z, bx: B.x, by: B.y, bz: B.z, arm: /Arm|Hand|Shoulder/.test(a), leg: /Leg|Foot|Toe/.test(a) };
});
const coats = ["CoatFL", "CoatFR", "CoatBL", "CoatBR"].map((n) => {
  const p = wp(n);
  return { index: boneByName.get(n), x: p.x, y: p.y, z: p.z, left: p.x > 0, front: p.z > 0 };
});
const handL = wp("LeftHand");
const handR = wp("RightHand");
const headP = wp("Head");
const armL = segs.find((s) => s.name === "LeftArm");
const armR = segs.find((s) => s.name === "RightArm");
const hairs = ["HairL", "HairR", "HairB", "HairF", "HairT"].map((n) => ({ name: n, index: boneByName.get(n) }));
const hairDir = {
  HairL: new THREE.Vector3(1, 0.4, 0).normalize(),
  HairR: new THREE.Vector3(-1, 0.4, 0).normalize(),
  HairB: new THREE.Vector3(0, 0.35, -1).normalize(),
  HairF: new THREE.Vector3(0, 0.5, 1).normalize(),
  HairT: new THREE.Vector3(0, 1, 0.1).normalize(),
};
function legCol(sign) {
  let sx = 0, sz = 0, c = 0;
  for (let i = 0; i < nv; i += 2) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (y < 0.04 || y > 0.34 || Math.abs(x) > 0.22) continue;
    if (sign > 0 ? x < 0.02 : x > -0.02) continue;
    sx += x; sz += z; c++;
  }
  return { x: sx / Math.max(1, c), z: sz / Math.max(1, c), c };
}
const legL = legCol(1);
const legR = legCol(-1);
const LEG_R2 = 0.085 * 0.085;
console.log("posed handL", handL.toArray().map((v) => v.toFixed(3)).join(","), "target", targetL.toArray().map((v) => v.toFixed(3)).join(","));
console.log("head", headP.toArray().map((v) => v.toFixed(3)).join(","), "legL", legL, "legR", legR);

const skinIndex = new Uint16Array(nv * 4);
const skinWeight = new Float32Array(nv * 4);
const color = new Float32Array(nv * 3);
const SIG = 0.1;
const SIG2 = 2 * SIG * SIG;
let legN = 0;
let armN = 0;
let coatN = 0;
let hairN = 0;
for (let i = 0; i < nv; i++) {
  const x = pos[i * 3];
  const y = pos[i * 3 + 1];
  const z = pos[i * 3 + 2];
  const dLeg = Math.min((x - legL.x) ** 2 + (z - legL.z) ** 2, (x - legR.x) ** 2 + (z - legR.z) ** 2);
  const nearLeg = y < 0.95 && y > 0.02 && dLeg < LEG_R2;
  const nearArm =
    y > handL.y - 0.08 &&
    y < 1.42 &&
    (segDist(x, y, z, armL.ax, armL.ay, armL.az, handL.x, handL.y, handL.z) < 0.12 * 0.12 ||
      segDist(x, y, z, armR.ax, armR.ay, armR.az, handR.x, handR.y, handR.z) < 0.12 * 0.12);
  if (nearLeg) legN++;
  if (nearArm) armN++;
  const scored = [];
  for (const seg of segs) {
    if (nearLeg && !seg.leg) continue;
    if (!nearLeg && seg.leg && y > 0.28) continue;
    if (nearArm && !seg.arm && y < 1.35) continue;
    if (!nearArm && seg.arm) continue;
    const d2 = segDist(x, y, z, seg.ax, seg.ay, seg.az, seg.bx, seg.by, seg.bz);
    scored.push({ i: seg.index, w: Math.exp(-d2 / SIG2) });
  }
  if (!scored.length) {
    for (const seg of segs) {
      const d2 = segDist(x, y, z, seg.ax, seg.ay, seg.az, seg.bx, seg.by, seg.bz);
      scored.push({ i: seg.index, w: Math.exp(-d2 / SIG2) });
    }
  }
  scored.sort((a, b) => b.w - a.w);
  const top = scored.slice(0, 4);
  // coat hem rides CoatFL/FR/BL/BR. Bones sit inside the skirt, so the radius
  // has to reach the shell. Legs and sleeves stay on their own chains.
  if (!nearLeg && !nearArm && y < 0.98 && y > 0.16) {
    let bestC = null;
    let bestD = 1e9;
    for (const c of coats) {
      const d2 = (x - c.x) ** 2 + (y - c.y) ** 2 + (z - c.z) ** 2;
      if (d2 < bestD) {
        bestD = d2;
        bestC = c;
      }
    }
    if (bestC && bestD < 0.34 * 0.34) {
      const blend = (1 - Math.sqrt(bestD) / 0.34) * 0.5;
      top[0].w *= 1 - blend;
      top.push({ i: bestC.index, w: (top[0].w + (top[1]?.w || 0)) * blend });
      coatN++;
    }
  }
  // afro only — the chest sits in front of the head joint and must not ride HairF
  const faceBox = Math.abs(x) < 0.1 && z > 0.04 && y > 1.42 && y < 1.72;
  const inHair =
    !faceBox &&
    !nearArm &&
    !nearLeg &&
    (y > 1.55 || (z < headP.z - 0.05 && y > 1.28) || (Math.abs(x) > 0.2 && y > 1.45 && z < 0.06));
  if (inHair) {
    const dx = x - headP.x, dy = y - headP.y, dz = z - headP.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > 0.08) {
      let bestH = hairs[0];
      let bestDot = -2;
      for (const h of hairs) {
        const dir = hairDir[h.name];
        const dot = (dx * dir.x + dy * dir.y + dz * dir.z) / dist;
        if (dot > bestDot) { bestDot = dot; bestH = h; }
      }
      if (bestH && bestDot > 0.15) {
        const blend = Math.min(0.7, 0.35 + (dist - 0.08) * 0.8) * Math.min(1, bestDot + 0.25);
        top[0].w *= 1 - blend;
        top.push({ i: bestH.index, w: (top[0].w + (top[1]?.w || 0)) * blend });
        hairN++;
      }
    }
  }
  top.sort((a, b) => b.w - a.w);
  const use = top.slice(0, 4);
  let sum = 0;
  for (const t of use) sum += t.w;
  if (sum < 1e-8) {
    skinIndex[i * 4] = boneByName.get("Hips");
    skinWeight[i * 4] = 1;
  } else {
    for (let k = 0; k < 4; k++) {
      const t = use[k];
      skinIndex[i * 4 + k] = t ? t.i : 0;
      skinWeight[i * 4 + k] = t ? t.w / sum : 0;
    }
  }
  const handD = Math.min((x - handL.x) ** 2 + (y - handL.y) ** 2 + (z - handL.z) ** 2, (x - handR.x) ** 2 + (y - handR.y) ** 2 + (z - handR.z) ** 2);
  const face = faceBox;
  const neck = !face && Math.abs(x) < 0.07 && z > -0.01 && y > 1.32 && y < 1.5;
  const skin = face || neck || handD < 0.05 * 0.05;
  const hairCol = !skin && (y > 1.5 || (y > 1.28 && z < headP.z - 0.04) || (y > 1.46 && Math.abs(x) > 0.16));
  const boot = nearLeg && y < 0.34;
  const pants = nearLeg && !boot && y < 0.78 && !skin;
  let r = 0.42, g = 0.07, b = 0.09;
  if (hairCol) { r = 0.08; g = 0.04; b = 0.035; }
  else if (skin) { r = 0.58; g = 0.36; b = 0.28; }
  else if (boot) { r = 0.06; g = 0.05; b = 0.045; }
  else if (pants) { r = 0.09; g = 0.06; b = 0.07; }
  color[i * 3] = r;
  color[i * 3 + 1] = g;
  color[i * 3 + 2] = b;
}
console.log("weights", nv, "legVerts", legN, "armVerts", armN, "coatVerts", coatN, "hairVerts", hairN);

// smooth normals
const normals = new Float32Array(nv * 3);
const ab = new THREE.Vector3();
const ac = new THREE.Vector3();
const nrm = new THREE.Vector3();
for (let t = 0; t < indices.length; t += 3) {
  const i0 = indices[t];
  const i1 = indices[t + 1];
  const i2 = indices[t + 2];
  ab.set(pos[i1 * 3] - pos[i0 * 3], pos[i1 * 3 + 1] - pos[i0 * 3 + 1], pos[i1 * 3 + 2] - pos[i0 * 3 + 2]);
  ac.set(pos[i2 * 3] - pos[i0 * 3], pos[i2 * 3 + 1] - pos[i0 * 3 + 1], pos[i2 * 3 + 2] - pos[i0 * 3 + 2]);
  nrm.crossVectors(ab, ac);
  for (const i of [i0, i1, i2]) {
    normals[i * 3] += nrm.x;
    normals[i * 3 + 1] += nrm.y;
    normals[i * 3 + 2] += nrm.z;
  }
}
let ny = 0;
let topN = 0;
for (let i = 0; i < nv; i++) {
  const x = normals[i * 3];
  const y = normals[i * 3 + 1];
  const z = normals[i * 3 + 2];
  const l = Math.hypot(x, y, z) || 1;
  normals[i * 3] /= l;
  normals[i * 3 + 1] /= l;
  normals[i * 3 + 2] /= l;
  if (pos[i * 3 + 1] > 1.7) {
    ny += normals[i * 3 + 1];
    topN++;
  }
}
console.log("top normal y", topN ? (ny / topN).toFixed(3) : "none");
if (topN && ny / topN < 0) {
  console.log("flipping winding");
  for (let t = 0; t < indices.length; t += 3) {
    const tmp = indices[t + 1];
    indices[t + 1] = indices[t + 2];
    indices[t + 2] = tmp;
  }
  for (let i = 0; i < normals.length; i++) normals[i] = -normals[i];
}

// drop old meshes, keep the armature
const doomed = [];
armature.traverse((o) => {
  if (o.isMesh) doomed.push(o);
});
for (const o of doomed) o.parent.remove(o);
const prune = (o) => {
  for (const c of [...o.children]) prune(c);
  if (o !== armature && !o.isBone && o.children.length === 0 && o.parent) o.parent.remove(o);
};
prune(armature);

const geo = new THREE.BufferGeometry();
geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
geo.setAttribute("color", new THREE.BufferAttribute(color, 3));
geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndex, 4));
geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeight, 4));
geo.setIndex(new THREE.BufferAttribute(indices, 1));
geo.computeBoundingSphere();
const mat = new THREE.MeshStandardMaterial({
  name: "PusherBody",
  color: "#ffffff",
  roughness: 0.58,
  metalness: 0,
  vertexColors: true,
});
const mesh = new THREE.SkinnedMesh(geo, mat);
mesh.name = "PusherBody";
mesh.frustumCulled = false;
armature.add(mesh);
skeleton.boneInverses = inverses;
mesh.bind(skeleton, new THREE.Matrix4());
// back to Mixamo rest so the clips (absolute quaternions) still match
skeleton.bones.forEach((b, i) => b.quaternion.copy(restQ[i]));
armature.updateMatrixWorld(true);

console.log("exporting");
const exporter = new GLTFExporter();
const bin = await new Promise((resolve, reject) => {
  exporter.parse(gltf.scene, resolve, reject, { binary: true, animations: gltf.animations });
});
const outPath = "/tmp/pusher_new.glb";
fs.writeFileSync(outPath, Buffer.from(bin));
console.log("wrote", outPath, fs.statSync(outPath).size);
