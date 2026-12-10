"""Download Microsoft Rocketbox avatars (MIT license) and convert them for the web.

Usage (from the voice-gemini-live-lab folder):
    python3 scripts/fetch_rocketbox.py                       # Ben + Maria defaults
    python3 scripts/fetch_rocketbox.py Male_Adult_05 ...     # any Adults/* avatar

For each avatar this downloads <Name>_facial.fbx (52 ARKit blendshapes + 15
Oculus visemes) and its TGA textures into .cache/rocketbox/<Name>/, then
writes web-ready files to public/models/rocketbox/<Name>/:
    <Name>_facial.fbx, textures as .jpg (color/specular) and .png (alpha,
    normals), and manifest.json describing them.

Requires Pillow (pip install pillow).
"""

import json
import site
import sys
import urllib.request
from pathlib import Path

# Allow running under `python3 -I` (isolated) while still finding Pillow.
sys.path.append(site.getusersitepackages())
from PIL import Image  # noqa: E402

REPO = "microsoft/Microsoft-Rocketbox"
BRANCH = "master"
ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "rocketbox"
OUT = ROOT / "public" / "models" / "rocketbox"
DEFAULTS = ["Male_Adult_03", "Female_Adult_02"]


def api_list(path):
    url = f"https://api.github.com/repos/{REPO}/contents/{path}?ref={BRANCH}"
    with urllib.request.urlopen(urllib.request.Request(url, headers={"Accept": "application/vnd.github+json"})) as res:
        return json.load(res)


def download(rel_path, dest):
    if dest.exists() and dest.stat().st_size > 0:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    url = f"https://raw.githubusercontent.com/{REPO}/{BRANCH}/{rel_path}"
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url) as res, open(tmp, "wb") as fh:
        while chunk := res.read(1 << 20):
            fh.write(chunk)
    tmp.rename(dest)


def _box_blur(arr, radius):
    """Separable box blur with edge clamping (works on HxW or HxWxC float arrays)."""
    import numpy as np

    out = arr
    for axis in (0, 1):
        pad = [(0, 0)] * out.ndim
        pad[axis] = (radius + 1, radius)
        c = np.cumsum(np.pad(out, pad, mode="edge"), axis=axis)
        hi = np.take(c, range(2 * radius + 1, c.shape[axis]), axis=axis)
        lo = np.take(c, range(0, c.shape[axis] - 2 * radius - 1), axis=axis)
        out = (hi - lo) / (2 * radius + 1)
    return out


def bleed_alpha(img):
    """Fill transparent texels with the colour of nearby opaque ones.

    The TGAs store white in transparent areas; with texture filtering that
    white bleeds into hair edges as a halo. Alpha-weighted blurs at growing
    radii push the real hair colour outward; alpha itself is unchanged.
    """
    import numpy as np

    rgba = np.asarray(img.convert("RGBA")).astype(np.float32)
    rgb, alpha = rgba[..., :3].copy(), rgba[..., 3]
    have = alpha > 8
    for radius in (1, 2, 4, 8, 16, 32, 64, 128):
        weight = have.astype(np.float32)
        acc = _box_blur(rgb * weight[..., None], radius)
        wsum = _box_blur(weight, radius)
        new = (~have) & (wsum > 1e-3)
        rgb[new] = acc[new] / wsum[new][..., None]
        have |= new
        if have.all():
            break
    out = np.dstack([np.clip(rgb, 0, 255), alpha]).astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def convert_texture(src, out_dir):
    """Returns (web filename, kind) for a TGA texture."""
    stem = src.stem  # e.g. f001_head_color
    img = Image.open(src)
    lower = stem.lower()
    if "opacity" in lower:
        name = f"{stem}.png"
        bleed_alpha(img).save(out_dir / name, optimize=True)
        return name, "opacity"
    if "normal" in lower:
        name = f"{stem}.png"
        img = img.convert("RGB")
        if "body" in lower:
            img = img.resize((1024, 1024), Image.LANCZOS)
        img.save(out_dir / name, optimize=True)
        return name, "normal_wrinkle" if "wrinkle" in lower else "normal"
    name = f"{stem}.jpg"
    img.convert("RGB").save(out_dir / name, quality=90, optimize=True, progressive=True)
    return name, "specular" if "specular" in lower else "color"


def fetch(name):
    base = f"Assets/Avatars/Adults/{name}"
    cache = CACHE / name
    out = OUT / name
    out.mkdir(parents=True, exist_ok=True)

    fbx = f"{name}_facial.fbx"
    print(f"[{name}] model")
    download(f"{base}/Export/{fbx}", cache / fbx)
    (out / fbx).write_bytes((cache / fbx).read_bytes())

    textures = {}
    for entry in api_list(f"{base}/Textures"):
        if not entry["name"].lower().endswith(".tga"):
            continue
        print(f"[{name}] texture {entry['name']} ({entry['size'] / 1e6:.1f} MB)")
        src = cache / entry["name"]
        download(f"{base}/Textures/{entry['name']}", src)
        web, kind = convert_texture(src, out)
        textures[entry["name"]] = {"file": web, "kind": kind}

    manifest = {
        "name": name,
        "source": f"https://github.com/{REPO}/tree/{BRANCH}/{base}",
        "license": "MIT (Microsoft Rocketbox Avatar Library)",
        "model": fbx,
        "textures": textures,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2))
    size = sum(f.stat().st_size for f in out.iterdir()) / 1e6
    print(f"[{name}] done → {out.relative_to(ROOT)} ({size:.1f} MB)")


if __name__ == "__main__":
    for avatar in sys.argv[1:] or DEFAULTS:
        fetch(avatar)
