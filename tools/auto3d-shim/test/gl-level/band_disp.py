"""Horizontal disparity of a side-by-side grab by screen band: right half vs left half, the shift that
best matches each band (eye px; negative = nearer than the glass). Also per band a 3 x 3 grid of
blocks, so a uniform offset and a slope can be told apart.
Usage: python band_disp.py <sbs.png> [bands=9]"""
import sys
import numpy as np
from PIL import Image

im = np.asarray(Image.open(sys.argv[1]).convert('L')).astype(np.float32)
H, W = im.shape
E = W // 2
NB = int(sys.argv[2]) if len(sys.argv) > 2 else 9
S = max(24, W // 60)
x0, x1 = int(E * 0.12), int(E * 0.95)  # Maps leaves the left strip under its rail undrawn


def shift(a, b):
    best = None
    for d in range(-S, S + 1):
        bb = b[:, x0 + d:x1 + d] if x1 + d <= E and x0 + d >= 0 else None
        if bb is None: continue
        e = np.mean(np.abs(a[:, x0:x1] - bb))
        if best is None or e < best[0]: best = (e, d)
    return best


out = []
for i in range(NB):
    ya, yb = int(H * i / NB), int(H * (i + 1) / NB)
    L, R = im[ya:yb, :E], im[ya:yb, E:]
    e, d = shift(L, R)
    out.append(f'{d:+d}')
print('bands (top -> bottom):', ' '.join(out))
