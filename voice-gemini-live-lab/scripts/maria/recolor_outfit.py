# Maria's outfit from the reference photos (assets/maria-reference/), painted onto the Rocketbox body texture:
# cream knit pullover -> sage-green cardigan (with a button placket), white shirt -> cream top,
# denim and bare legs -> charcoal trousers, black shoes -> taupe slip-ons. Shading and knit
# detail are kept by scaling each target colour with the original pixel's brightness.
import sys, site
sys.path.insert(0, site.getusersitepackages())
import numpy as np
from PIL import Image, ImageFilter, ImageDraw

src, out = sys.argv[1], sys.argv[2]
im = np.asarray(Image.open(src).convert('RGB')).astype(np.float32) / 255
H, W, _ = im.shape
mx, mn = im.max(2), im.min(2)
val = mx
sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
r, g, b = im[..., 0], im[..., 1], im[..., 2]
hue = np.degrees(np.arctan2(np.sqrt(3) * (g - b), 2 * r - g - b)) % 360
ys, xs = np.mgrid[0:H, 0:W]
fy, fx = ys / H, xs / W
lum = 0.3 * r + 0.59 * g + 0.11 * b

skin = (hue > 2) & (hue < 40) & (sat > 0.18) & (val > 0.3)
sweater = (hue > 40) & (hue < 120) & (sat < 0.22) & (val > 0.3) & ~skin
shirt = (((hue > 150) & (hue < 280)) | (sat < 0.03)) & (sat < 0.14) & (val > 0.5) & ~sweater
denim = (hue > 170) & (hue < 250) & (sat > 0.12) & (val < 0.65)
legs = skin & (fy > 0.74)
shoe_zone = (fy < 0.2) & (((fx > 0.16) & (fx < 0.34)) | ((fx > 0.66) & (fx < 0.84)))
shoes = shoe_zone & ~skin & (val < 0.75) & (val > 0.02)

def feather(mask, radius=2):
    m = Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius))
    return np.asarray(m).astype(np.float32)[..., None] / 255

out_im = im.copy()
def paint(mask, rgb, contrast=1.0, lift=0.0):
    global out_im
    if not mask.any():
        return
    ref = np.median(lum[mask])
    ratio = np.clip((lum / max(ref, 1e-3)) ** contrast, 0.35, 1.7)[..., None]
    target = np.array(rgb, np.float32)[None, None, :] / 255
    col = np.clip(target * ratio + lift, 0, 1)
    f = feather(mask)
    out_im = out_im * (1 - f) + col * f
    print(f'painted {mask.mean() * 100:.1f}% of the texture, ref lum {ref:.2f}')

paint(sweater, (104, 128, 98), contrast=1.15)
paint(shirt, (233, 226, 212), contrast=0.8)
paint(denim, (58, 57, 60), contrast=0.9)
paint(legs, (56, 55, 58), contrast=0.45)
paint(shoes, (138, 122, 106), contrast=0.2, lift=0.0)

img = Image.fromarray((np.clip(out_im, 0, 1) * 255).astype(np.uint8))
# cardigan placket and buttons down the front, below the V neck
d = ImageDraw.Draw(img, 'RGBA')
cols = np.where(shirt[int(H * 0.5):int(H * 0.56), :].any(0))[0]
cx = int(np.median(cols)) if len(cols) else W // 2
vtip = int(H * 0.555)
d.rectangle([cx - int(W * 0.004), vtip, cx + int(W * 0.004), int(H * 0.755)], fill=(60, 78, 58, 110))
for i in range(5):
    y = vtip + int(H * 0.025) + i * int(H * 0.038)
    rad = int(W * 0.0055)
    d.ellipse([cx - rad, y - rad, cx + rad, y + rad], fill=(72, 86, 70, 255), outline=(40, 50, 40, 255))
    d.ellipse([cx - rad // 2, y - rad // 2, cx + rad // 2, y + rad // 2], outline=(105, 120, 100, 255))
img.save(out, quality=93)
print('saved', out, img.size, 'placket at x', cx)
