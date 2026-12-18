"""
AI-upscale a texture with a Real-ESRGAN model (CPU, tiled), then resize to a
target size. Used to give AI-generated characters finer face detail (eyes,
lashes, lips) than their source atlas provides.

  python -I upscale-texture.py <in.png> <out.png> <weights.pth> [--size 4096] [--tile 192]

Weights: RealESRGAN_x4plus.pth / realesr-general-x4v3.pth from the official
xinntao/Real-ESRGAN GitHub releases. Requires: torch (CPU is fine), spandrel,
pillow, numpy. Detail is reconstructed by the model, not recovered: review
faces after upscaling.
"""
import argparse
import os
import time

import numpy as np
import torch
from PIL import Image
from spandrel import ModelLoader

p = argparse.ArgumentParser()
p.add_argument("src")
p.add_argument("dst")
p.add_argument("weights")
p.add_argument("--size", type=int, default=4096, help="output size (square), 0 = native x4")
p.add_argument("--tile", type=int, default=192)
a = p.parse_args()

torch.set_num_threads(os.cpu_count() or 4)
desc = ModelLoader().load_from_file(a.weights)
model = desc.model.eval()
s = desc.scale

img = np.asarray(Image.open(a.src).convert("RGB"), dtype=np.float32) / 255.0
H, W, _ = img.shape
out = np.zeros((H * s, W * s, 3), np.float32)
pad, tile = 16, a.tile
tiles = [(y, x) for y in range(0, H, tile) for x in range(0, W, tile)]
t0 = time.time()
for n, (y, x) in enumerate(tiles, 1):
    # Overlapping tiles: process with padding, keep only the centre (no seams).
    y0, x0 = max(0, y - pad), max(0, x - pad)
    y1, x1 = min(H, y + tile + pad), min(W, x + tile + pad)
    t = torch.from_numpy(np.ascontiguousarray(img[y0:y1, x0:x1].transpose(2, 0, 1))).unsqueeze(0)
    with torch.inference_mode():
        r = model(t)[0].clamp(0, 1).numpy().transpose(1, 2, 0)
    oy, ox = (y - y0) * s, (x - x0) * s
    h, w = min(tile, H - y) * s, min(tile, W - x) * s
    out[y * s:y * s + h, x * s:x * s + w] = r[oy:oy + h, ox:ox + w]
    if n % 10 == 0 or n == len(tiles):
        print(f"{n}/{len(tiles)} tiles, {time.time() - t0:.0f}s", flush=True)

res = Image.fromarray((out * 255.0 + 0.5).astype(np.uint8))
if a.size:
    res = res.resize((a.size, a.size), Image.LANCZOS)
res.save(a.dst)
print(f"saved {a.dst} {res.size[0]}x{res.size[1]} in {time.time() - t0:.0f}s")
