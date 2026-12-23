// Fit warden-game.glb (static sculpt, no rig) onto the in-game 78-bone Warden.
// The sculpt stands with arms down; the Mixamo rig is a T-pose. Shoulder and
// elbow rotations pose the donor surface onto the sculpt, weights are copied
// from the nearest donor vertices, then each sculpt vertex is inverse-skinned
// back into bind pose so the existing 10 clips still drive it. Inverse bind
// matrices and clips are kept as exported. The backpack, which has no bone of
// its own, is pinned to the spine so Run/Shoot can't swing it through the body.
import fs from "fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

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
THREE.ImageLoader.prototype.load = function (_url, onLoad) {
  if (onLoad) onLoad({ width: 1, height: 1 });
  return { abort() {} };
};

const SRC = "/tmp/warden/warden-game.glb";
const DONOR = "/workspace/public/models/warden.glb";
const OUT = "/tmp/warden/warden_rigged.glb";

function parseGlb(path) {
  const buf = fs.readFileSync(path);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 12;
  let json;
  let bin;
  while (off + 8 <= buf.length) {
    const clen = dv.getUint32(off, true);
    const ctype = buf.toString("utf8", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + clen);
    if (ctype === "JSON") json = JSON.parse(data.toString("utf8"));
    else bin = Buffer.from(data);
    off += 8 + clen;
  }
  return { json, bin };
}

function readAccessor(json, bin, idx) {
  const a = json.accessors[idx];
  const bv = json.bufferViews[a.bufferView];
  const start = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const ncomp = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  const csize = { 5126: 4, 5125: 4, 5123: 2, 5121: 1 }[a.componentType];
  const stride = bv.byteStride || csize * ncomp;
  const out = new Float32Array(a.count * ncomp);
  for (let i = 0; i < a.count; i++) {
    const base = start + i * stride;
    for (let k = 0; k < ncomp; k++) {
      const o = base + k * csize;
      if (a.componentType === 5126) out[i * ncomp + k] = bin.readFloatLE(o);
      else if (a.componentType === 5125) out[i * ncomp + k] = bin.readUInt32LE(o);
      else if (a.componentType === 5123) out[i * ncomp + k] = bin.readUInt16LE(o);
      else out[i * ncomp + k] = bin[o];
    }
  }
  return { array: out, count: a.count, ncomp };
}

function loadGltf(path) {
  const buf = fs.readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Promise((resolve, reject) => new GLTFLoader().parse(ab, "", resolve, reject));
}

function buildGrid(pos, cell) {
  const grid = new Map();
  const n = pos.length / 3;
  for (let i = 0; i < n; i++) {
    const key = `${Math.floor(pos[i * 3] / cell)},${Math.floor(pos[i * 3 + 1] / cell)},${Math.floor(pos[i * 3 + 2] / cell)}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }
  return grid;
}

function nearest(grid, pos, nrm, x, y, z, nx, ny, nz, cell, useNrm) {
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  const cz = Math.floor(z / cell);
  const hits = [];
  const gather = (ring) => {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dy = -ring; dy <= ring; dy++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (ring > 0 && Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== ring) continue;
          const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (const i of bucket) {
            const ddx = pos[i * 3] - x;
            const ddy = pos[i * 3 + 1] - y;
            const ddz = pos[i * 3 + 2] - z;
            const dot = nrm ? nrm[i * 3] * nx + nrm[i * 3 + 1] * ny + nrm[i * 3 + 2] * nz : 1;
            hits.push({ i, d: ddx * ddx + ddy * ddy + ddz * ddz, dot });
          }
        }
      }
    }
  };
  gather(0);
  gather(1);
  let bestD = Infinity;
  for (const h of hits) if (h.d < bestD) bestD = h.d;
  if (bestD > cell * cell) {
    gather(2);
    bestD = Infinity;
    for (const h of hits) if (h.d < bestD) bestD = h.d;
    if (bestD > (cell * 2) ** 2) gather(3);
  }
  let pool = hits;
  if (useNrm && nrm) {
    const facing = hits.filter((h) => h.dot > 0.05);
    if (facing.length) pool = facing;
  }
  pool.sort((a, b) => a.d - b.d);
  return pool.slice(0, 4);
}

console.log("loading donor");
const gltf = await loadGltf(DONOR);
const meshes = [];
gltf.scene.traverse((o) => {
  if (o.isSkinnedMesh) meshes.push(o);
});
const skeleton = meshes[0].skeleton;
const bones = skeleton.bones;
const inverses = skeleton.boneInverses.map((m) => m.clone());
const bindQ = bones.map((b) => b.quaternion.clone());
console.log(
  "donor meshes",
  meshes.length,
  "bones",
  bones.length,
  "clips",
  gltf.animations.map((a) => a.name).join(","),
);

const donor = [];
for (const mesh of meshes) {
  const pos = mesh.geometry.attributes.position.array;
  const nrm = mesh.geometry.attributes.normal.array;
  const si = mesh.geometry.attributes.skinIndex.array;
  const sw = mesh.geometry.attributes.skinWeight.array;
  const n = pos.length / 3;
  for (let i = 0; i < n; i++) {
    donor.push({
      px: pos[i * 3],
      py: pos[i * 3 + 1],
      pz: pos[i * 3 + 2],
      nx: nrm[i * 3],
      ny: nrm[i * 3 + 1],
      nz: nrm[i * 3 + 2],
      i0: si[i * 4],
      i1: si[i * 4 + 1],
      i2: si[i * 4 + 2],
      i3: si[i * 4 + 3],
      w0: sw[i * 4],
      w1: sw[i * 4 + 1],
      w2: sw[i * 4 + 2],
      w3: sw[i * 4 + 3],
    });
  }
}
console.log("donor verts", donor.length);
let donorYMax = 0;
for (const d of donor) donorYMax = Math.max(donorYMax, d.py);

const boneBy = (n) => bones.find((b) => b.name === n);
const LArm = boneBy("LeftArm");
const RArm = boneBy("RightArm");
const LF = boneBy("LeftForeArm");
const RF = boneBy("RightForeArm");
const AX = new THREE.Vector3();
const Q = new THREE.Quaternion();
const PQ = new THREE.Quaternion();

function setWorldQuat(bone, world) {
  bone.parent.getWorldQuaternion(PQ);
  bone.quaternion.copy(PQ.invert().multiply(world));
  bone.updateMatrixWorld(true);
}
function rotateWorld(bone, axis, ang) {
  bone.getWorldQuaternion(Q);
  AX.copy(axis);
  setWorldQuat(bone, new THREE.Quaternion().setFromAxisAngle(AX, ang).multiply(Q));
}
function restore() {
  bones.forEach((b, i) => b.quaternion.copy(bindQ[i]));
  gltf.scene.updateMatrixWorld(true);
}
const ZAXIS = new THREE.Vector3(0, 0, 1);
const XAXIS = new THREE.Vector3(1, 0, 0);
function applyPose(drop, elbow, forward) {
  restore();
  rotateWorld(LArm, ZAXIS, -drop);
  rotateWorld(RArm, ZAXIS, drop);
  if (forward) {
    rotateWorld(LArm, XAXIS, forward);
    rotateWorld(RArm, XAXIS, forward);
  }
  if (elbow) {
    LF.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(ZAXIS, elbow));
    RF.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(ZAXIS, -elbow));
    LF.updateMatrixWorld(true);
    RF.updateMatrixWorld(true);
  }
  skeleton.update();
}

function skinDonor(list, mats, outPos, outNrm) {
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    let x = 0, y = 0, z = 0, nx = 0, ny = 0, nz = 0;
    const ids = [d.i0, d.i1, d.i2, d.i3];
    const ws = [d.w0, d.w1, d.w2, d.w3];
    for (let k = 0; k < 4; k++) {
      const w = ws[k];
      if (w < 1e-5) continue;
      const o = ids[k] * 16;
      const bx = mats[o] * d.px + mats[o + 4] * d.py + mats[o + 8] * d.pz + mats[o + 12];
      const by = mats[o + 1] * d.px + mats[o + 5] * d.py + mats[o + 9] * d.pz + mats[o + 13];
      const bz = mats[o + 2] * d.px + mats[o + 6] * d.py + mats[o + 10] * d.pz + mats[o + 14];
      x += bx * w;
      y += by * w;
      z += bz * w;
      const r00 = mats[o], r01 = mats[o + 4], r02 = mats[o + 8];
      const r10 = mats[o + 1], r11 = mats[o + 5], r12 = mats[o + 9];
      const r20 = mats[o + 2], r21 = mats[o + 6], r22 = mats[o + 10];
      nx += (r00 * d.nx + r01 * d.ny + r02 * d.nz) * w;
      ny += (r10 * d.nx + r11 * d.ny + r12 * d.nz) * w;
      nz += (r20 * d.nx + r21 * d.ny + r22 * d.nz) * w;
    }
    outPos[i * 3] = x;
    outPos[i * 3 + 1] = y;
    outPos[i * 3 + 2] = z;
    const l = Math.hypot(nx, ny, nz) || 1;
    outNrm[i * 3] = nx / l;
    outNrm[i * 3 + 1] = ny / l;
    outNrm[i * 3 + 2] = nz / l;
  }
}

console.log("reading sculpt");
const src = parseGlb(SRC);
const prim = src.json.meshes[0].primitives[0];
const srcPos = readAccessor(src.json, src.bin, prim.attributes.POSITION);
const srcNrm = readAccessor(src.json, src.bin, prim.attributes.NORMAL);
const srcUv = readAccessor(src.json, src.bin, prim.attributes.TEXCOORD_0);
const srcIdx = readAccessor(src.json, src.bin, prim.indices);
const nv = srcPos.count;
let sculptY = 0;
for (let i = 0; i < nv; i++) sculptY = Math.max(sculptY, srcPos.array[i * 3 + 1]);
const SCALE = donorYMax / sculptY;
console.log("sculpt verts", nv, "tris", srcIdx.array.length / 3, "scale", SCALE.toFixed(4), "donorY", donorYMax.toFixed(3));

// Coarse donor subset for the pose search.
const stepD = Math.max(1, Math.floor(donor.length / 28000));
const subset = [];
for (let i = 0; i < donor.length; i += stepD) subset.push(donor[i]);
const subPos = new Float32Array(subset.length * 3);
const subNrm = new Float32Array(subset.length * 3);
const sampleStep = Math.max(1, Math.floor(nv / 2200));
const samples = [];
for (let i = 0; i < nv; i += sampleStep) samples.push(i);

const CELL = 0.05;
function poseError(drop, elbow, forward, zoff) {
  applyPose(drop, elbow, forward);
  skinDonor(subset, skeleton.boneMatrices, subPos, subNrm);
  const grid = buildGrid(subPos, CELL);
  let sum = 0;
  let n = 0;
  let upper = 0;
  let un = 0;
  for (const i of samples) {
    const x = srcPos.array[i * 3] * SCALE;
    const y = srcPos.array[i * 3 + 1] * SCALE;
    const z = srcPos.array[i * 3 + 2] * SCALE + zoff;
    const hits = nearest(grid, subPos, null, x, y, z, 0, 1, 0, CELL, false);
    if (!hits.length) continue;
    const d = Math.sqrt(hits[0].d);
    sum += d;
    n++;
    if (y > 0.95) {
      upper += d;
      un++;
    }
  }
  return { mean: n ? sum / n : 1e9, upper: un ? upper / un : 1e9 };
}

console.log("searching pose");
let best = { mean: 1e9 };
const drops = [0.7, 0.95, 1.15, 1.35, 1.55];
const elbows = [0, 0.35, 0.7, 1.05];
const forwards = [-0.25, 0, 0.25];
const zoffs = [-0.04, 0, 0.04, 0.08];
for (const drop of drops) {
  for (const elbow of elbows) {
    for (const forward of forwards) {
      for (const zoff of zoffs) {
        const e = poseError(drop, elbow, forward, zoff);
        if (e.mean < best.mean) best = { drop, elbow, forward, zoff, ...e };
      }
    }
  }
}
console.log("coarse", JSON.stringify(best));
// refine around the winner
let refine = { ...best };
for (let drop = best.drop - 0.12; drop <= best.drop + 0.12; drop += 0.06) {
  for (let elbow = Math.max(0, best.elbow - 0.2); elbow <= best.elbow + 0.2; elbow += 0.1) {
    for (let forward = best.forward - 0.12; forward <= best.forward + 0.12; forward += 0.06) {
      for (let zoff = best.zoff - 0.03; zoff <= best.zoff + 0.03; zoff += 0.015) {
        const e = poseError(drop, elbow, forward, zoff);
        if (e.mean < refine.mean) refine = { drop, elbow, forward, zoff, ...e };
      }
    }
  }
}
best = refine;
console.log("refined", JSON.stringify(best));

applyPose(best.drop, best.elbow, best.forward);
const hand = new THREE.Vector3();
boneBy("LeftHand").getWorldPosition(hand);
console.log("posed left hand", hand.toArray().map((v) => +v.toFixed(3)));
boneBy("RightHand").getWorldPosition(hand);
console.log("posed right hand", hand.toArray().map((v) => +v.toFixed(3)));

console.log("skinning full donor");
const dPos = new Float32Array(donor.length * 3);
const dNrm = new Float32Array(donor.length * 3);
skinDonor(donor, skeleton.boneMatrices, dPos, dNrm);
const dSkinI = new Uint16Array(donor.length * 4);
const dSkinW = new Float32Array(donor.length * 4);
for (let i = 0; i < donor.length; i++) {
  const d = donor[i];
  dSkinI.set([d.i0, d.i1, d.i2, d.i3], i * 4);
  dSkinW.set([d.w0, d.w1, d.w2, d.w3], i * 4);
}
const grid = buildGrid(dPos, 0.04);
const posedMats = new Float32Array(skeleton.boneMatrices);

const spineI = bones.findIndex((b) => b.name === "Spine");
const spine1I = bones.findIndex((b) => b.name === "Spine1");
const spine2I = bones.findIndex((b) => b.name === "Spine2");
const hipsI = bones.findIndex((b) => b.name === "Hips");
const armNames = new Set(["LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand", "RightShoulder", "RightArm", "RightForeArm", "RightHand"]);
const armIds = new Set(bones.map((b, i) => (armNames.has(b.name) || /Hand|Arm|Shoulder/.test(b.name) ? i : -1)).filter((i) => i >= 0));

const zoff = best.zoff;
const pos = new Float32Array(nv * 3);
const nrm = new Float32Array(nv * 3);
const uv = new Float32Array(nv * 2);
const skinIndex = new Uint16Array(nv * 4);
const skinWeight = new Float32Array(nv * 4);
let distSum = 0;
let distMax = 0;
let far = 0;
let pinned = 0;
const M = new THREE.Matrix4();
const invM = new THREE.Matrix4();
const nMat = new THREE.Matrix3();
const v4 = new THREE.Vector4();
const n3 = new THREE.Vector3();

console.log("transferring weights + inverse skin");
for (let i = 0; i < nv; i++) {
  const x = srcPos.array[i * 3] * SCALE;
  const y = srcPos.array[i * 3 + 1] * SCALE;
  const z = srcPos.array[i * 3 + 2] * SCALE + zoff;
  let nx = srcNrm.array[i * 3];
  let ny = srcNrm.array[i * 3 + 1];
  let nz = srcNrm.array[i * 3 + 2];
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl;
  ny /= nl;
  nz /= nl;
  uv[i * 2] = srcUv.array[i * 2];
  uv[i * 2 + 1] = srcUv.array[i * 2 + 1];

  const hits = nearest(grid, dPos, dNrm, x, y, z, nx, ny, nz, 0.04, true);
  const acc = new Map();
  if (!hits.length) {
    acc.set(0, 1);
    far++;
  } else {
    const d0 = Math.sqrt(hits[0].d);
    distSum += d0;
    distMax = Math.max(distMax, d0);
    if (d0 > 0.06) far++;
    if (d0 < 0.004) {
      const j = hits[0].i;
      for (let k = 0; k < 4; k++) {
        const w = dSkinW[j * 4 + k];
        if (w > 1e-5) acc.set(dSkinI[j * 4 + k], w);
      }
    } else {
      let wsum = 0;
      const ws = hits.map((h) => {
        const w = 1 / (Math.sqrt(h.d) + 1e-4);
        wsum += w;
        return w;
      });
      hits.forEach((h, hi) => {
        const bw = ws[hi] / wsum;
        for (let k = 0; k < 4; k++) {
          const w = dSkinW[h.i * 4 + k];
          if (w < 1e-5) continue;
          const bi = dSkinI[h.i * 4 + k];
          acc.set(bi, (acc.get(bi) || 0) + w * bw);
        }
      });
    }
  }

  // Backpack sits behind the ribs. Arm weights here get dragged through the
  // chest on Shoot, so pin that shell to the spine chain.
  const behind = z < -0.05 && y > 0.72 && y < 1.32 && Math.abs(x) < 0.34;
  let armW = 0;
  for (const [bi, w] of acc) if (armIds.has(bi)) armW += w;
  if (behind && armW > 0.35) {
    acc.clear();
    if (y < 0.92) {
      acc.set(spineI, 0.65);
      acc.set(hipsI, 0.35);
    } else if (y < 1.12) {
      acc.set(spine1I, 0.7);
      acc.set(spineI, 0.3);
    } else {
      acc.set(spine2I, 0.75);
      acc.set(spine1I, 0.25);
    }
    pinned++;
  }

  const ranked = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  let sum = 0;
  for (const [, w] of ranked) sum += w;
  const ids = [0, 0, 0, 0];
  const ws = [0, 0, 0, 0];
  for (let k = 0; k < 4; k++) {
    const t = ranked[k];
    ids[k] = t ? t[0] : 0;
    ws[k] = t && sum > 0 ? t[1] / sum : 0;
    skinIndex[i * 4 + k] = ids[k];
    skinWeight[i * 4 + k] = ws[k];
  }

  M.elements.fill(0);
  for (let k = 0; k < 4; k++) {
    const w = ws[k];
    if (w < 1e-5) continue;
    const o = ids[k] * 16;
    for (let e = 0; e < 16; e++) M.elements[e] += w * posedMats[o + e];
  }
  const det = M.determinant();
  if (Math.abs(det) < 1e-6) {
    pos[i * 3] = x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = z;
    nrm[i * 3] = nx;
    nrm[i * 3 + 1] = ny;
    nrm[i * 3 + 2] = nz;
  } else {
    invM.copy(M).invert();
    v4.set(x, y, z, 1).applyMatrix4(invM);
    pos[i * 3] = v4.x;
    pos[i * 3 + 1] = v4.y;
    pos[i * 3 + 2] = v4.z;
    nMat.setFromMatrix4(M).invert().transpose();
    n3.set(nx, ny, nz).applyMatrix3(nMat).normalize();
    nrm[i * 3] = n3.x;
    nrm[i * 3 + 1] = n3.y;
    nrm[i * 3 + 2] = n3.z;
  }
  if (i > 0 && i % 40000 === 0) console.log("  ", i, "/", nv);
}
console.log("nn mean", (distSum / nv).toFixed(4), "max", distMax.toFixed(4), "far>6cm", far, "backpack pinned", pinned);

restore();
skeleton.boneInverses = inverses;
skeleton.update();

const geo = new THREE.BufferGeometry();
geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
geo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndex, 4));
geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeight, 4));
geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(srcIdx.array), 1));
geo.computeBoundingSphere();

const mat = new THREE.MeshStandardMaterial({
  name: "WardenBody",
  color: "#ffffff",
  roughness: 0.85,
  metalness: 0.15,
});
const mesh = new THREE.SkinnedMesh(geo, mat);
mesh.name = "WardenBody";
mesh.frustumCulled = false;
const parent = meshes[0].parent;
for (const old of meshes) old.parent.remove(old);
parent.add(mesh);
mesh.bind(skeleton, new THREE.Matrix4());
skeleton.boneInverses = inverses.map((m) => m.clone());

console.log("exporting");
const exporter = new GLTFExporter();
const bin = await new Promise((resolve, reject) => {
  exporter.parse(gltf.scene, resolve, reject, { binary: true, animations: gltf.animations });
});
const barePath = "/tmp/warden/warden_bare.glb";
fs.writeFileSync(barePath, Buffer.from(bin));
console.log("bare", Buffer.from(bin).length);

const bare = parseGlb(barePath);
const images = src.json.images.map((img) => {
  const bv = src.json.bufferViews[img.bufferView];
  const start = bv.byteOffset || 0;
  return { mime: img.mimeType, name: img.name, bytes: src.bin.subarray(start, start + bv.byteLength) };
});
let cursor = bare.bin.length;
const parts = [bare.bin];
const views = [];
for (const img of images) {
  const pad = (4 - (cursor % 4)) % 4;
  if (pad) {
    parts.push(Buffer.alloc(pad));
    cursor += pad;
  }
  views.push(cursor);
  parts.push(Buffer.from(img.bytes));
  cursor += img.bytes.length;
}
const newBin = Buffer.concat(parts);
bare.json.buffers[0].byteLength = newBin.length;
bare.json.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
bare.json.images = images.map((img, i) => {
  const bvIndex = bare.json.bufferViews.length;
  bare.json.bufferViews.push({ buffer: 0, byteOffset: views[i], byteLength: img.bytes.length });
  return { mimeType: img.mime, bufferView: bvIndex, name: img.name };
});
// order in the sculpt: 0 normal, 1 basecolor, 2 metallic-roughness
bare.json.textures = [
  { sampler: 0, source: 1, name: "WardenBaseColor" },
  { sampler: 0, source: 2, name: "WardenORM" },
  { sampler: 0, source: 0, name: "WardenNormal" },
];
const material = bare.json.materials.find((m) => m.name === "WardenBody") || bare.json.materials[0];
material.name = "WardenBody";
material.doubleSided = false;
material.alphaMode = "OPAQUE";
material.pbrMetallicRoughness = {
  baseColorFactor: [1, 1, 1, 1],
  metallicFactor: 1,
  roughnessFactor: 1,
  baseColorTexture: { index: 0 },
  metallicRoughnessTexture: { index: 1 },
};
material.normalTexture = { index: 2 };

const jsonStr = JSON.stringify(bare.json);
const jsonBuf = Buffer.from(jsonStr);
const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
const binPad = (4 - (newBin.length % 4)) % 4;
const total = 12 + 8 + jsonBuf.length + jsonPad + 8 + newBin.length + binPad;
const out = Buffer.alloc(total);
out.writeUInt32LE(0x46546c67, 0);
out.writeUInt32LE(2, 4);
out.writeUInt32LE(total, 8);
let o = 12;
out.writeUInt32LE(jsonBuf.length + jsonPad, o);
out.writeUInt32LE(0x4e4f534a, o + 4);
jsonBuf.copy(out, o + 8);
out.fill(0x20, o + 8 + jsonBuf.length, o + 8 + jsonBuf.length + jsonPad);
o += 8 + jsonBuf.length + jsonPad;
out.writeUInt32LE(newBin.length + binPad, o);
out.writeUInt32LE(0x004e4942, o + 4);
newBin.copy(out, o + 8);
fs.writeFileSync(OUT, out);
console.log("wrote", OUT, out.length);
