// Nearest-surface transfer of the original Pusher's colors onto the sculpt.
import fs from "fs";

const samples = new Float32Array(fs.readFileSync("/tmp/pusher_colored_samples.bin").buffer);
const N = samples.length / 10;
const verts = new Float32Array(fs.readFileSync("/tmp/pusher_newpos.bin").buffer);
const V = verts.length / 6;
console.log("samples", N, "verts", V);

for (let i = 0; i < N; i++) {
  const o = i * 10;
  const y = samples[o + 1];
  // the sculpt's head sits higher than the old avatar's
  if (y > 1.15) samples[o + 1] = y + 0.1 * Math.min(1, (y - 1.15) / 0.3);
}

const CELL = 0.04;
const grid = new Map();
function key(ix, iy, iz) { return ix + iy * 4096 + iz * 16777216; }
for (let i = 0; i < N; i++) {
  const o = i * 10;
  const k = key(Math.floor(samples[o] / CELL), Math.floor(samples[o + 1] / CELL), Math.floor(samples[o + 2] / CELL));
  let bin = grid.get(k);
  if (!bin) { bin = []; grid.set(k, bin); }
  bin.push(i);
}
console.log("cells", grid.size);

let hairR = 0, hairG = 0, hairB = 0, hairN = 0;
for (let i = 0; i < N; i++) {
  if (samples[i * 10 + 9] !== 6) continue;
  hairR += samples[i * 10 + 6]; hairG += samples[i * 10 + 7]; hairB += samples[i * 10 + 8]; hairN++;
}
hairR /= hairN; hairG /= hairN; hairB /= hairN;
console.log("hair avg", hairR.toFixed(3), hairG.toFixed(3), hairB.toFixed(3));

const COAT = [0.3, 0.035, 0.04];
const PANTS = [0.012, 0.01, 0.012];
const SHOE = [0.018, 0.016, 0.015];
const out = new Float32Array(V * 3);
const FACE = new Set([2, 4, 5, 8]);

function consider(i, x, y, z, nx, ny, nz, best, bestFace, maxD, faceZone) {
  const o = i * 10;
  const mat = samples[o + 9];
  if (faceZone && mat === 6) return;
  const dx = samples[o] - x, dy = samples[o + 1] - y, dz = samples[o + 2] - z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist > maxD) return;
  const dot = nx * samples[o + 3] + ny * samples[o + 4] + nz * samples[o + 5];
  if (dot < 0.0 && maxD < 0.12) return;
  const score = dist + (dot < 0.15 ? 0.025 : 0);
  if (score < best.score) {
    best.score = score; best.dist = dist; best.mat = mat;
    best.r = samples[o + 6]; best.g = samples[o + 7]; best.b = samples[o + 8];
  }
  if (FACE.has(mat) && dist < bestFace.dist && dot > -0.1) {
    bestFace.dist = dist;
    bestFace.r = samples[o + 6]; bestFace.g = samples[o + 7]; bestFace.b = samples[o + 8];
    bestFace.mat = mat;
  }
}

for (let v = 0; v < V; v++) {
  const x = verts[v * 6], y = verts[v * 6 + 1], z = verts[v * 6 + 2];
  const nx = verts[v * 6 + 3], ny = verts[v * 6 + 4], nz = verts[v * 6 + 5];
  const faceZone = y > 1.42 && y < 1.68 && Math.abs(x) < 0.11 && z > -0.01 && nz > -0.15;
  const best = { score: 1e9, dist: 1e9, mat: -1, r: COAT[0], g: COAT[1], b: COAT[2] };
  const bestFace = { dist: 1e9, r: 0, g: 0, b: 0, mat: -1 };
  const ix = Math.floor(x / CELL), iy = Math.floor(y / CELL), iz = Math.floor(z / CELL);
  for (const rad of [1, 2, 5]) {
    const maxD = rad * CELL;
    for (let dx = -rad; dx <= rad; dx++)
      for (let dy = -rad; dy <= rad; dy++)
        for (let dz = -rad; dz <= rad; dz++) {
          const bin = grid.get(key(ix + dx, iy + dy, iz + dz));
          if (!bin) continue;
          for (let k = 0; k < bin.length; k++) consider(bin[k], x, y, z, nx, ny, nz, best, bestFace, maxD, faceZone);
        }
    if (faceZone ? bestFace.dist < 0.045 : best.dist < maxD * 0.9) break;
  }
  let r, g, b;
  if (faceZone && bestFace.dist < 0.09) {
    r = bestFace.r; g = bestFace.g; b = bestFace.b;
  } else if (best.dist < 0.16 && !(faceZone && best.mat === 6)) {
    r = best.r; g = best.g; b = best.b;
  } else if (y > 1.22 && (z < 0.02 || y > 1.48 || Math.abs(x) > 0.14)) {
    r = hairR; g = hairG; b = hairB;
  } else if (y < 0.22) {
    r = SHOE[0]; g = SHOE[1]; b = SHOE[2];
  } else if (y < 0.72 && Math.abs(Math.abs(x) - 0.11) < 0.07 && z > -0.04) {
    r = PANTS[0]; g = PANTS[1]; b = PANTS[2];
  } else {
    r = COAT[0]; g = COAT[1]; b = COAT[2];
  }
  out[v * 3] = r; out[v * 3 + 1] = g; out[v * 3 + 2] = b;
  if ((v & 32767) === 0) console.log("vert", v);
}
fs.writeFileSync("/tmp/pusher_colors.bin", Buffer.from(out.buffer));
console.log("wrote colors", V);
