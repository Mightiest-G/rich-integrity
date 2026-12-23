// Fit Pusher-S-Rebuilt-Textured.glb onto the in-game 91-bone Pusher rig.
// The sculpt is static (no skin). Weights are transferred from the current
// PusherBody by inverse-distance blend of the nearest donor vertices, after a
// uniform scale + Z shift that lands the new body on the old one. Rest pose,
// inverse bind matrices, and the 10 Mixamo clips are kept as-is.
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

const SRC = "/tmp/pusher_rebuilt/Pusher-S-Rebuilt-Textured.glb";
const DONOR = "/workspace/public/models/pusher.glb";
const OUT = "/tmp/pusher_textured_rigged.glb";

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
  return { array: out, count: a.count, ncomp, index: a.type === "SCALAR" };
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
    const x = pos[i * 3];
    const y = pos[i * 3 + 1];
    const z = pos[i * 3 + 2];
    const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }
  return grid;
}

function nearest(grid, pos, nrm, x, y, z, nx, ny, nz, cell) {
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
            hits.push({ i, d: ddx * ddx + ddy * ddy + ddz * ddz, dot: nrm[i * 3] * nx + nrm[i * 3 + 1] * ny + nrm[i * 3 + 2] * nz });
          }
        }
      }
    }
  };
  gather(0);
  gather(1);
  let bestD = hits.length ? Math.min(...hits.map((h) => h.d)) : Infinity;
  // a point just outside this 3x3x3 can still be closer than a bad in-cell hit
  if (bestD > cell * cell) {
    gather(2);
    bestD = hits.length ? Math.min(...hits.map((h) => h.d)) : Infinity;
    if (bestD > (cell * 2) ** 2) gather(3);
  }
  const facing = hits.filter((h) => h.dot > 0.05);
  const pool = facing.length ? facing : hits;
  pool.sort((a, b) => a.d - b.d);
  return pool.slice(0, 4);
}

console.log("loading donor");
const gltf = await loadGltf(DONOR);
let donor = null;
gltf.scene.traverse((o) => {
  if (o.isSkinnedMesh) donor = o;
});
if (!donor) throw new Error("donor has no skinned mesh");
const skeleton = donor.skeleton;
const inverses = skeleton.boneInverses.map((m) => m.clone());
const dPos = donor.geometry.attributes.position.array;
const dNrm = donor.geometry.attributes.normal.array;
const dSkinI = donor.geometry.attributes.skinIndex.array;
const dSkinW = donor.geometry.attributes.skinWeight.array;
console.log("donor verts", dPos.length / 3, "bones", skeleton.bones.length, "clips", gltf.animations.map((a) => a.name).join(","));

console.log("reading sculpt");
const src = parseGlb(SRC);
const prim = src.json.meshes[0].primitives[0];
const srcPos = readAccessor(src.json, src.bin, prim.attributes.POSITION);
const srcNrm = readAccessor(src.json, src.bin, prim.attributes.NORMAL);
const srcUv = readAccessor(src.json, src.bin, prim.attributes.TEXCOORD_0);
const srcIdx = readAccessor(src.json, src.bin, prim.indices);
const nv = srcPos.count;
console.log("sculpt verts", nv, "tris", srcIdx.array.length / 3);

// height of the in-game body (feet at 0) / sculpt height (0..1)
let yMax = 0;
for (let i = 0; i < dPos.length; i += 3) yMax = Math.max(yMax, dPos[i + 1]);
const SCALE = yMax;
console.log("scale", SCALE.toFixed(4));

const CELL = 0.035;
const grid = buildGrid(dPos, CELL);

function sampleError(zoff) {
  let sum = 0;
  let n = 0;
  const step = Math.floor(nv / 2500);
  for (let i = 0; i < nv; i += step) {
    const x = srcPos.array[i * 3] * SCALE;
    const y = srcPos.array[i * 3 + 1] * SCALE;
    const z = srcPos.array[i * 3 + 2] * SCALE + zoff;
    const hits = nearest(grid, dPos, dNrm, x, y, z, 0, 1, 0, CELL);
    if (!hits.length) continue;
    sum += Math.sqrt(hits[0].d);
    n++;
  }
  return n ? sum / n : 1e9;
}

let bestZ = -0.09;
let bestE = sampleError(bestZ);
for (let z = -0.14; z <= -0.04; z += 0.005) {
  const e = sampleError(z);
  if (e < bestE) {
    bestE = e;
    bestZ = z;
  }
}
console.log("z offset", bestZ.toFixed(3), "sample nn", bestE.toFixed(4));

const pos = new Float32Array(nv * 3);
const nrm = new Float32Array(nv * 3);
const uv = new Float32Array(nv * 2);
for (let i = 0; i < nv; i++) {
  pos[i * 3] = srcPos.array[i * 3] * SCALE;
  pos[i * 3 + 1] = srcPos.array[i * 3 + 1] * SCALE;
  pos[i * 3 + 2] = srcPos.array[i * 3 + 2] * SCALE + bestZ;
  let nx = srcNrm.array[i * 3];
  let ny = srcNrm.array[i * 3 + 1];
  let nz = srcNrm.array[i * 3 + 2];
  const l = Math.hypot(nx, ny, nz) || 1;
  nrm[i * 3] = nx / l;
  nrm[i * 3 + 1] = ny / l;
  nrm[i * 3 + 2] = nz / l;
  uv[i * 2] = srcUv.array[i * 2];
  uv[i * 2 + 1] = srcUv.array[i * 2 + 1];
}

const skinIndex = new Uint16Array(nv * 4);
const skinWeight = new Float32Array(nv * 4);
let distSum = 0;
let distMax = 0;
let far = 0;
const boneHits = new Map();
console.log("transferring weights");
for (let i = 0; i < nv; i++) {
  const hits = nearest(grid, dPos, dNrm, pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2], CELL);
  if (!hits.length) {
    skinIndex[i * 4] = 0;
    skinWeight[i * 4] = 1;
    far++;
    continue;
  }
  const d0 = Math.sqrt(hits[0].d);
  distSum += d0;
  distMax = Math.max(distMax, d0);
  if (d0 > 0.06) far++;
  const acc = new Map();
  if (d0 < 0.004) {
    const j = hits[0].i;
    for (let k = 0; k < 4; k++) {
      const w = dSkinW[j * 4 + k];
      if (w < 1e-5) continue;
      acc.set(dSkinI[j * 4 + k], w);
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
  const ranked = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  let sum = 0;
  for (const [, w] of ranked) sum += w;
  for (let k = 0; k < 4; k++) {
    const t = ranked[k];
    skinIndex[i * 4 + k] = t ? t[0] : 0;
    skinWeight[i * 4 + k] = t && sum > 0 ? t[1] / sum : 0;
    if (t) boneHits.set(t[0], (boneHits.get(t[0]) || 0) + 1);
  }
  if (i > 0 && i % 80000 === 0) console.log("  ", i, "/", nv);
}
console.log("nn mean", (distSum / nv).toFixed(4), "max", distMax.toFixed(4), "far>6cm", far);
const interesting = ["RightHand", "LeftHand", "Head", "Hips", "CoatFL", "CoatFR", "CoatBL", "CoatBR", "HairL", "HairR", "HairB", "HairF", "HairT"];
for (const name of interesting) {
  const bi = skeleton.bones.findIndex((b) => b.name === name);
  console.log("  influence", name, boneHits.get(bi) || 0);
}

const indices = Uint32Array.from(srcIdx.array);
const geo = new THREE.BufferGeometry();
geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
geo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndex, 4));
geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeight, 4));
geo.setIndex(new THREE.BufferAttribute(indices, 1));
geo.computeBoundingSphere();

const mat = new THREE.MeshStandardMaterial({
  name: "PusherBody",
  color: "#ffffff",
  roughness: 0.9,
  metalness: 0,
  side: THREE.DoubleSide,
});
const mesh = new THREE.SkinnedMesh(geo, mat);
mesh.name = "PusherBody";
mesh.frustumCulled = false;
donor.parent.add(mesh);
donor.parent.remove(donor);
skeleton.boneInverses = inverses;
mesh.bind(skeleton, new THREE.Matrix4());

console.log("exporting");
const exporter = new GLTFExporter();
const bin = await new Promise((resolve, reject) => {
  exporter.parse(gltf.scene, resolve, reject, { binary: true, animations: gltf.animations });
});
fs.writeFileSync("/tmp/pusher_textured_bare.glb", Buffer.from(bin));
console.log("bare", Buffer.from(bin).length);

// Embed the original 8K JPEG. The exporter has no image decoder here, so the
// bytes are copied straight out of the sculpt instead of being re-encoded.
const bare = parseGlb("/tmp/pusher_textured_bare.glb");
const imgAcc = src.json.images[0];
const imgBv = src.json.bufferViews[imgAcc.bufferView];
const jpeg = src.bin.subarray(imgBv.byteOffset || 0, (imgBv.byteOffset || 0) + imgBv.byteLength);
const pad = (4 - (bare.bin.length % 4)) % 4;
const jpegOff = bare.bin.length + pad;
const newBin = Buffer.concat([bare.bin, Buffer.alloc(pad), jpeg]);
bare.json.buffers[0].byteLength = newBin.length;
const bvIndex = bare.json.bufferViews.length;
bare.json.bufferViews.push({ buffer: 0, byteOffset: jpegOff, byteLength: jpeg.length });
bare.json.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
bare.json.textures = [{ sampler: 0, source: 0, name: "PusherBaseColor" }];
bare.json.images = [{ mimeType: "image/jpeg", bufferView: bvIndex, name: "PusherBaseColor" }];
const material = bare.json.materials[0];
material.name = "PusherBody";
material.doubleSided = true;
material.alphaMode = "OPAQUE";
material.pbrMetallicRoughness = material.pbrMetallicRoughness || {};
material.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, 1];
material.pbrMetallicRoughness.metallicFactor = 0;
material.pbrMetallicRoughness.roughnessFactor = 0.9;
material.pbrMetallicRoughness.baseColorTexture = { index: 0 };
delete material.alphaCutoff;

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
