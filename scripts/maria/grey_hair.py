# Grey hair for Maria (reference: short salt-and-pepper bob): turn the brown hair painted on
# the scalp (head texture) and the hair cards (opacity texture) grey, keeping strand detail.
import sys, site
sys.path.insert(0, site.getusersitepackages())
import numpy as np
from PIL import Image, ImageFilter

def hsv(im):
    mx, mn = im.max(2), im.min(2)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    hue = np.degrees(np.arctan2(np.sqrt(3) * (g - b), 2 * r - g - b)) % 360
    return hue, sat, mx

def to_grey(rgb, lum, mask, lo=0.36, hi=0.86, warm=0.012):
    # salt and pepper: map the strand brightness onto a grey ramp
    l = (lum - np.percentile(lum[mask], 3)) / max(1e-3, np.percentile(lum[mask], 97) - np.percentile(lum[mask], 3))
    l = np.clip(l, 0, 1) ** 0.8
    grey = lo + (hi - lo) * l
    out = np.stack([grey + warm, grey + warm * 0.6, grey], -1)
    return np.clip(out, 0, 1)

# head texture: scalp hair (brown, darker than skin) and eyebrows
head = np.asarray(Image.open(sys.argv[1]).convert('RGB')).astype(np.float32) / 255
H, W, _ = head.shape
hue, sat, val = hsv(head)
lum = 0.3 * head[..., 0] + 0.59 * head[..., 1] + 0.11 * head[..., 2]
ys, xs = np.mgrid[0:H, 0:W] / np.array([H, W])[:, None, None]
brownish = (hue > 8) & (hue < 50) & (sat > 0.2) & (val < 0.5) & (lum < 0.36)
# only where hair is painted: outside the face and ears, plus the hair strips at the bottom
face = ((xs - 0.5) / 0.215) ** 2 + ((ys - 0.36) / 0.245) ** 2 < 1
ears = (((xs - 0.235) / 0.06) ** 2 + ((ys - 0.36) / 0.095) ** 2 < 1) | (((xs - 0.765) / 0.06) ** 2 + ((ys - 0.36) / 0.095) ** 2 < 1)
rect = lambda x0, x1, y0, y1: (xs > x0) & (xs < x1) & (ys > y0) & (ys < y1)
skinlike = (hue < 35) & (sat > 0.22) & (val > 0.45)
strips = (rect(0.24, 0.47, 0.75, 0.9) | rect(0.43, 0.95, 0.82, 0.99) | rect(0.7, 0.98, 0.65, 0.82)) & ~skinlike & (sat > 0.12)
strips &= ~((((xs - 0.265) / 0.085) ** 2 + ((ys - 0.915) / 0.075) ** 2) < 1)  # the eyeball texture
hair = (brownish & (ys < 0.52) & ~face & ~ears) | (strips & (lum < 0.5))
m = Image.fromarray((hair * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.5))
f = np.asarray(m).astype(np.float32)[..., None] / 255
out = head * (1 - f) + to_grey(head, lum, hair, lo=0.3, hi=0.72) * f
# eyebrows: keep them, but greyer (light brown-grey in the reference)
brows = face & (ys > 0.22) & (ys < 0.31) & (np.abs(xs - 0.5) > 0.03) & (np.abs(xs - 0.5) < 0.14) & (lum < 0.5) & (sat > 0.2)
bf = np.asarray(Image.fromarray((brows * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))).astype(np.float32)[..., None] / 255
grey = (0.3 * out[..., 0] + 0.59 * out[..., 1] + 0.11 * out[..., 2])[..., None]
out = out * (1 - 0.55 * bf) + np.concatenate([grey * 1.04, grey, grey * 0.97], -1) * 0.55 * bf
Image.fromarray((out * 255).astype(np.uint8)).save(sys.argv[2], quality=94)
print('head hair pixels', f'{hair.mean() * 100:.1f}%')

# hair cards: RGBA, recolour every opaque pixel
op = Image.open(sys.argv[3]).convert('RGBA')
a = np.asarray(op).astype(np.float32) / 255
rgb, alpha = a[..., :3], a[..., 3]
lum = 0.3 * rgb[..., 0] + 0.59 * rgb[..., 1] + 0.11 * rgb[..., 2]
mask = alpha > 0.1
g = to_grey(rgb, lum, mask, lo=0.42, hi=0.92)
res = np.concatenate([np.where(mask[..., None], g, rgb), alpha[..., None]], -1)
Image.fromarray((res * 255).astype(np.uint8)).save(sys.argv[4])
print('hair cards recoloured')
