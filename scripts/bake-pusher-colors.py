"""Project the original Pusher textures onto the sculpt vertex colors."""
import json
import struct
from PIL import Image

def srgb_to_lin(c):
    c = c / 255.0
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4

def load_img(path):
    im = Image.open(path).convert("RGBA")
    return im, im.size[0], im.size[1]

def sample(im, w, h, u, v):
    # glTF v is up
    x = int(max(0, min(w - 1, u * w)))
    y = int(max(0, min(h - 1, (1.0 - v) * h)))
    return im.getpixel((x, y))

skin, sw, sh = load_img("/tmp/pusher_tex/SKin.png")
hair, hw, hh = load_img("/tmp/pusher_tex/HairCard0_Color_1K.png")
eyes, ew, eh = load_img("/tmp/pusher_tex/Eyes2.jpg")
brows, bw, bh = load_img("/tmp/pusher_tex/Eyebrows-Transparent-Images.png")

import numpy as np

def nearest_opaque(im, thresh, rounds=24):
    arr = np.asarray(im)
    h, w = arr.shape[:2]
    mask = arr[:, :, 3] > thresh
    yy, xx = np.indices((h, w))
    dist = np.where(mask, 0, 10_000_000).astype(np.int32)
    cy = np.where(mask, yy, 0).astype(np.int32)
    cx = np.where(mask, xx, 0).astype(np.int32)
    for rad in (16, 8, 4, 2, 1, 1, 1):
        for dy in (-rad, 0, rad):
            for dx in (-rad, 0, rad):
                if dx == 0 and dy == 0:
                    continue
                dcy = np.roll(cy, (dy, dx), (0, 1))
                dcx = np.roll(cx, (dy, dx), (0, 1))
                if dy > 0:
                    dcy[:dy, :] = -1
                elif dy < 0:
                    dcy[dy:, :] = -1
                if dx > 0:
                    dcx[:, :dx] = -1
                elif dx < 0:
                    dcx[:, dx:] = -1
                valid = dcy >= 0
                nd = (yy - dcy) ** 2 + (xx - dcx) ** 2
                better = valid & (nd < dist)
                dist[better] = nd[better]
                cy[better] = dcy[better]
                cx[better] = dcx[better]
    return arr[cy, cx]

hair_near = nearest_opaque(hair, 80)
brow_near = nearest_opaque(brows, 40)
print("nearest-opaque maps ready")

def sample_near(table, w, h, u, v):
    x = int(max(0, min(w - 1, u * w)))
    y = int(max(0, min(h - 1, (1.0 - v) * h)))
    r, g, b, a = (int(v) for v in table[y, x])
    return r, g, b, a

# original in-game coat is the boosted linear color (raw 0.08 vanished in the mist)
COAT = (0.30, 0.035, 0.04)
PANTS = (0.012, 0.010, 0.012)
SHOE = (0.018, 0.016, 0.015)
TOP = (0.015, 0.013, 0.014)
LASH = (0.01, 0.008, 0.008)

raw = open("/tmp/pusher_samples.bin", "rb").read()
n = len(raw) // 24
vals = struct.unpack("<" + "f" * (n * 6), raw)

# class -> list of (x,y,z,r,g,b) linear, transparent texels dropped
buckets = {i: [] for i in range(10)}
skin_front = [0, 0, 0, 0]
for i in range(n):
    x, y, z, u, v, cls = vals[i * 6 : i * 6 + 6]
    c = int(cls)
    if c == 0:
        col = COAT
    elif c == 1:
        col = PANTS
    elif c == 2:
        col = SHOE
    elif c == 3:
        col = TOP
    elif c == 8:
        col = LASH
    elif c in (4, 9):
        r, g, b, a = sample(skin, sw, sh, u, v)
        if a < 20:
            continue
        col = (srgb_to_lin(r), srgb_to_lin(g), srgb_to_lin(b))
        if c == 4 and z > 0.05 and 1.4 < y < 1.75 and abs(x) < 0.12:
            skin_front[0] += col[0]
            skin_front[1] += col[1]
            skin_front[2] += col[2]
            skin_front[3] += 1
    elif c == 5:
        r, g, b, a = sample_near(hair_near, hw, hh, u, v)
        col = (srgb_to_lin(r), srgb_to_lin(g), srgb_to_lin(b))
    elif c == 6:
        r, g, b, a = sample(eyes, ew, eh, u, v)
        col = (srgb_to_lin(r), srgb_to_lin(g), srgb_to_lin(b))
    elif c == 7:
        r, g, b, a = sample_near(brow_near, bw, bh, u, v)
        if a < 10:
            continue
        col = (srgb_to_lin(r), srgb_to_lin(g), srgb_to_lin(b))
    else:
        continue
    buckets[c].append((x, y, z, col[0], col[1], col[2]))

print("bucket sizes", {k: len(v) for k, v in buckets.items()})
if skin_front[3]:
    FACE = tuple(skin_front[i] / skin_front[3] for i in range(3))
else:
    FACE = (0.16, 0.07, 0.05)
print("face avg linear", tuple(round(v, 3) for v in FACE))

def fill_grid(pts, origin, dims, cell):
    """Average colors into a grid, then spread each empty cell to the nearest filled one."""
    col = np.zeros(dims + (3,), np.float32)
    w = np.zeros(dims, np.float32)
    ox, oy, oz = origin
    nx, ny, nz = dims
    for x, y, z, r, g, b in pts:
        ix = int((x - ox) / cell)
        iy = int((y - oy) / cell)
        iz = int((z - oz) / cell)
        if 0 <= ix < nx and 0 <= iy < ny and 0 <= iz < nz:
            col[ix, iy, iz, 0] += r
            col[ix, iy, iz, 1] += g
            col[ix, iy, iz, 2] += b
            w[ix, iy, iz] += 1
    filled = w > 0
    col[filled] /= w[filled, None]
    # 6-connected nearest fill, a few centimetres is enough
    inf = 10_000
    dist = np.full(dims, inf, np.int16)
    dist[filled] = 0
    # store nearest color index via the color itself, propagated
    for _ in range(8):
        grow = dist > 0
        # pull from -x neighbors that are closer
        left = np.full(dims, inf, np.int16)
        left[1:, :, :] = dist[:-1, :, :] + 1
        take = left < dist
        dist[take] = left[take]
        col[take] = col[:-1, :, :][take[1:]] if False else col[take]
        # doing the copy correctly:
    # simpler iterative copy
    dist = np.full(dims, inf, np.int16)
    dist[filled] = 0
    src = col.copy()
    for _ in range(18):
        for axis, sign in ((0, 1), (0, -1), (1, 1), (1, -1), (2, 1), (2, -1)):
            dshift = np.roll(dist, -sign, axis=axis)
            cshift = np.roll(src, -sign, axis=axis)
            # roll wraps; kill the wrapped edge
            if axis == 0:
                if sign == 1:
                    dshift[-1, :, :] = inf
                else:
                    dshift[0, :, :] = inf
            elif axis == 1:
                if sign == 1:
                    dshift[:, -1, :] = inf
                else:
                    dshift[:, 0, :] = inf
            else:
                if sign == 1:
                    dshift[:, :, -1] = inf
                else:
                    dshift[:, :, 0] = inf
            better = (dshift + 1) < dist
            dist[better] = dshift[better] + 1
            src[better] = cshift[better]
    return src, dist, origin, cell

def lookup(grid, x, y, z):
    src, dist, origin, cell = grid
    ix = int((x - origin[0]) / cell)
    iy = int((y - origin[1]) / cell)
    iz = int((z - origin[2]) / cell)
    nx, ny, nz = dist.shape
    if not (0 <= ix < nx and 0 <= iy < ny and 0 <= iz < nz):
        return None, 999
    if dist[ix, iy, iz] > 9000:
        return None, 999
    return src[ix, iy, iz], dist[ix, iy, iz] * cell

# head region grids. Hair can sit further out, so a slightly coarser cell.
face_origin = (-0.22, 1.25, -0.15)
face_dims = (44, 70, 40)  # 0.01 m
face_cell = 0.01
hair_origin = (-0.45, 1.05, -0.55)
hair_dims = (45, 50, 45)  # 0.02 m
hair_cell = 0.02
hand_origin = (-0.9, 0.6, -0.3)
hand_dims = (90, 40, 30)
hand_cell = 0.02

face_pts = buckets[4] + buckets[6] + buckets[7] + buckets[8]
# eyes, brows and lashes should win over skin in the same cell: put them last by
# painting features onto a separate grid and preferring it
skin_grid = fill_grid(buckets[4], face_origin, face_dims, face_cell)
feat_grid = fill_grid(buckets[6] + buckets[7] + buckets[8], face_origin, face_dims, face_cell)
hair_grid = fill_grid(buckets[5], hair_origin, hair_dims, hair_cell)
hand_grid = fill_grid(buckets[9] + buckets[4], hand_origin, hand_dims, hand_cell)
print("grids ready")

# new mesh positions + normals
glb = open("/workspace/public/models/pusher.glb", "rb").read()
jlen = struct.unpack_from("<I", glb, 12)[0]
js = json.loads(glb[20 : 20 + jlen])
bin_off = 20 + jlen + 8
prim = js["meshes"][0]["primitives"][0]

def read_attr(idx):
    acc = js["accessors"][idx]
    bv = js["bufferViews"][acc["bufferView"]]
    start = bin_off + (bv.get("byteOffset") or 0) + (acc.get("byteOffset") or 0)
    stride = bv.get("byteStride") or 12
    out = []
    for i in range(acc["count"]):
        out.append(struct.unpack_from("<fff", glb, start + i * stride))
    return out

pos = read_attr(prim["attributes"]["POSITION"])
nrm = read_attr(prim["attributes"]["NORMAL"])
print("verts", len(pos))

colors = []
stats = {}
for i, ((x, y, z), (nx, ny, nz)) in enumerate(zip(pos, nrm)):
    hand_l = (x - 0.304) ** 2 + (y - 0.867) ** 2 + (z + 0.026) ** 2
    hand_r = (x + 0.304) ** 2 + (y - 0.867) ** 2 + (z + 0.026) ** 2
    leg = min((x - 0.108) ** 2 + (z - 0.007) ** 2, (x + 0.106) ** 2 + (z - 0.008) ** 2)
    face = abs(x) < 0.12 and z > 0.015 and 1.42 < y < 1.70 and nz > 0.05
    hair = (not face) and (
        y > 1.62
        or (y > 1.22 and z < -0.015)
        or (y > 1.40 and abs(x) > 0.14 and z < 0.06)
    )
    if hand_l < 0.06 ** 2 or hand_r < 0.06 ** 2:
        kind = "hand"
        hit, d = lookup(hand_grid, x, y, z)
        col = tuple(hit) if hit is not None and d < 0.08 else FACE
    elif y < 0.30 and leg < 0.09 ** 2:
        kind = "shoe"
        col = SHOE
    elif y < 0.95 and leg < 0.075 ** 2:
        kind = "pants"
        col = PANTS
    elif face:
        kind = "face"
        feat, fd = lookup(feat_grid, x, y, z)
        skin_hit, sd = lookup(skin_grid, x, y, z)
        if feat is not None and fd < 0.028 and (skin_hit is None or fd < sd + 0.004):
            col = tuple(feat)
            kind = "feature"
        elif skin_hit is not None and sd < 0.08:
            col = tuple(skin_hit)
        else:
            col = FACE
    elif hair:
        kind = "hair"
        hit, d = lookup(hair_grid, x, y, z)
        col = tuple(hit) if hit is not None and d < 0.28 else (0.015, 0.009, 0.008)
    else:
        kind = "coat"
        if abs(x) < 0.08 and z > 0.03 and 1.05 < y < 1.38:
            kind = "top"
            col = TOP
        else:
            col = COAT
    stats[kind] = stats.get(kind, 0) + 1
    colors.append(col)

print("stats", stats)
out = bytearray(len(colors) * 12)
for i, (r, g, b) in enumerate(colors):
    struct.pack_into("<fff", out, i * 12, r, g, b)
open("/tmp/pusher_colors.bin", "wb").write(out)
print("wrote colors", len(colors))
