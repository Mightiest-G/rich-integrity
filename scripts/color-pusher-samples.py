"""Sample the original Pusher textures onto the dumped surface points."""
import numpy as np
from PIL import Image

samples = np.fromfile("/tmp/pusher_samples.bin", dtype=np.float32).reshape(-1, 9)

def load(path):
    im = Image.open(path).convert("RGBA")
    return np.asarray(im)

skin = load("/tmp/pusher_tex/SKin.png")
hair = load("/tmp/pusher_tex/HairCard0_Color_1K.png")
eyes = load("/tmp/pusher_tex/Eyes2.jpg")
brows = load("/tmp/pusher_tex/Eyebrows-Transparent-Images.png")

def bilinear(img, u, v):
    h, w = img.shape[:4], img.shape[1]
    h = img.shape[0]
    w = img.shape[1]
    x = np.mod(u, 1.0) * (w - 1)
    y = (1.0 - np.mod(v, 1.0)) * (h - 1)
    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    x1 = np.clip(x0 + 1, 0, w - 1)
    y1 = np.clip(y0 + 1, 0, h - 1)
    x0 = np.clip(x0, 0, w - 1)
    y0 = np.clip(y0, 0, h - 1)
    tx = (x - x0)[:, None]
    ty = (y - y0)[:, None]
    c00 = img[y0, x0].astype(np.float32)
    c10 = img[y0, x1].astype(np.float32)
    c01 = img[y1, x0].astype(np.float32)
    c11 = img[y1, x1].astype(np.float32)
    return (c00 * (1 - tx) + c10 * tx) * (1 - ty) + (c01 * (1 - tx) + c11 * tx) * ty

def srgb_to_linear(c):
    x = c / 255.0
    a = c[:, 3:4] / 255.0 if c.shape[1] == 4 else None
    rgb = np.where(x[:, :3] <= 0.04045, x[:, :3] / 12.92, ((x[:, :3] + 0.055) / 1.055) ** 2.4)
    return rgb, a

# solid colors are already linear, matched to how the game showed the old materials
# Coat uses the in-game boost (scene replaces the near-black factor so the coat reads)
SOLID = {
    0: (0.30, 0.035, 0.040),   # coat
    1: (0.55, 0.52, 0.48),     # small chest piece
    7: (0.012, 0.010, 0.012),  # pants
    9: (0.02, 0.018, 0.018),   # top
    10: (0.018, 0.016, 0.015), # shoes
    2: (0.012, 0.008, 0.008),  # lashes
}

keep = []

for mat, img, alpha_min in (
    (4, skin, None),
    (6, hair, 0.45),
    (8, eyes, None),
    (5, brows, 0.35),
):
    if mat == 6:
        sel = samples[:, 8] == 6
    else:
        sel = samples[:, 8] == mat
    idx = np.flatnonzero(sel)
    if len(idx) == 0:
        continue
    cols, alpha = srgb_to_linear(bilinear(img, samples[idx, 6], samples[idx, 7]))
    if alpha is not None and alpha_min is not None:
        ok = alpha[:, 0] >= alpha_min
        idx = idx[ok]
        cols = cols[ok]
    block = np.concatenate([samples[idx, :6], cols.astype(np.float32), samples[idx, 8:9]], axis=1)
    keep.append(block)
    print("tex", mat, "kept", len(idx))

for mat, rgb in SOLID.items():
    sel = samples[:, 8] == mat
    if mat == 2:
        sel = sel & (samples[:, 1] > 1.0)  # eye lashes only, not the stray foot curve
    idx = np.flatnonzero(sel)
    if len(idx) == 0:
        continue
    cols = np.tile(np.array(rgb, np.float32), (len(idx), 1))
    block = np.concatenate([samples[idx, :6], cols, samples[idx, 8:9]], axis=1)
    keep.append(block)
    print("solid", mat, "kept", len(idx))

out = np.concatenate(keep).astype(np.float32)
out.tofile("/tmp/pusher_colored_samples.bin")
print("colored", len(out), out.shape)
