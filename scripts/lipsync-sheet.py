"""Compose the side-by-side lip-sync sheet written by scripts/lipsync-sheet.mjs.
    python3 scripts/lipsync-sheet.py <dir> <out.png> [human crop x0,y0,x1,y1]
"""
import json
import os
import site
import sys

sys.path.insert(0, site.getusersitepackages())
from PIL import Image, ImageDraw  # noqa: E402

d, out = sys.argv[1], sys.argv[2]
hbox = tuple(int(v) for v in (sys.argv[3] if len(sys.argv) > 3 else "120,200,220,270").split(","))
labels = json.load(open(os.path.join(d, "labels.json")))
picks = labels["picks"]
W, H = 200, 140
rows = [("Real speaker (GRID " + labels["talker"] + ")", "human", hbox), ("Maria: the model's visemes", "visemes", None), ("Maria: learned motion", "learned", None)]
sheet = Image.new("RGB", (160 + W * len(picks), 40 + (H + 8) * len(rows)), "white")
dr = ImageDraw.Draw(sheet)
dr.text((8, 8), f"“{labels['text']}”", fill="black")
for i, p in enumerate(picks):
    dr.text((160 + i * W + 6, 24), f"{p['word']}  /{p['ph']}/  {p['t']:.2f}s", fill="black")
for r, (title, prefix, box) in enumerate(rows):
    y = 40 + r * (H + 8)
    dr.text((8, y + H // 2 - 6), title, fill="black")
    for i in range(len(picks)):
        path = os.path.join(d, f"{prefix}-{i}.jpg")
        if not os.path.exists(path):
            continue
        im = Image.open(path)
        if box is None:
            w, h = im.size
            box_i = (int(w * 0.28), int(h * 0.70), int(w * 0.72), int(h * 0.97))
        else:
            box_i = box
        crop = im.crop(box_i)
        crop = crop.resize((W - 4, int((W - 4) * crop.size[1] / crop.size[0])))
        if crop.size[1] > H:
            top = (crop.size[1] - H) // 2
            crop = crop.crop((0, top, crop.size[0], top + H))
        sheet.paste(crop, (160 + i * W, y))
sheet.save(out)
print(out)
