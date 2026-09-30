"""Combine visual-test screenshots into one labeled contact sheet.

    python3 scripts/contact-sheet.py <dir> <out.png> [columns] [tile_width] [name-prefix]
"""

import site
import sys
from pathlib import Path

sys.path.append(site.getusersitepackages())
from PIL import Image, ImageDraw  # noqa: E402

src = Path(sys.argv[1])
out = Path(sys.argv[2])
cols = int(sys.argv[3]) if len(sys.argv) > 3 else 5
tile_w = int(sys.argv[4]) if len(sys.argv) > 4 else 300
prefix = sys.argv[5] if len(sys.argv) > 5 else ""

files = sorted(p for p in src.glob(f"{prefix}*.png") if p.name != out.name)
if not files:
    sys.exit(f"no PNGs in {src}")
first = Image.open(files[0])
tile_h = round(first.height * tile_w / first.width)
rows = (len(files) + cols - 1) // cols
sheet = Image.new("RGB", (cols * tile_w, rows * (tile_h + 20)), (30, 33, 36))
draw = ImageDraw.Draw(sheet)
for i, f in enumerate(files):
    r, c = divmod(i, cols)
    img = Image.open(f).convert("RGB").resize((tile_w, tile_h), Image.LANCZOS)
    sheet.paste(img, (c * tile_w, r * (tile_h + 20) + 20))
    draw.text((c * tile_w + 6, r * (tile_h + 20) + 4), f.stem, fill=(235, 235, 235))
sheet.save(out)
print(f"{out} ({len(files)} tiles)")
