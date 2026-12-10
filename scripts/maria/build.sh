#!/bin/sh
# Rebuild Maria's textures from the reference photos in assets/maria-reference/:
#   1. paint the front photo onto the Rocketbox head (face-transfer.js, MediaPipe, headless Chrome)
#   2. recolour the outfit to the reference: sage cardigan, cream top, charcoal trousers, taupe shoes
#   3. turn the painted and card hair grey
# The bob haircut itself is built at load time (public/js/hair.js).
# Needs: npm run fetch-models, Google Chrome, Python 3 with numpy and Pillow.
set -e
cd "$(dirname "$0")/../.."
TMP=$(mktemp -d)
OUT=public/characters/maria
mkdir -p "$OUT"
node scripts/maria/paint_face.mjs assets/maria-reference/front-face.png "$TMP"
python3 -I scripts/maria/recolor_outfit.py "$TMP/painted_body.png" "$OUT/body_color.jpg"
python3 -I scripts/maria/grey_hair.py "$TMP/painted_head.jpg" "$OUT/head_color.jpg" public/models/rocketbox/Female_Adult_02/f002_opacity_color.png "$OUT/opacity_color.png"
rm -rf "$TMP"
echo "Maria rebuilt in $OUT"
