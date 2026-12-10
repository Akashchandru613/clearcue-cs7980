// The naming task's picture card on the patient's table (Vidu mode). The patient's photo has a white folded card
// standing in front of her; for each item, the item's picture is drawn onto that card's front face in the video,
// in perspective, so it looks printed on it, instead of a picture dropped over the stage. She leans forward to
// look at it (Vidu) and does not touch it; should Vidu move the card anyway, the picture leaves it until the card
// stands on its spot again. The page reads both from the video: the card's face, and her head (leaning in, sitting
// back), each against how it looked when the item came.
//
// The face is four corners in 0-1 picture coordinates (top-left, top-right, bottom-right, bottom-left), from the
// scene file of the default photo, or found in an uploaded photo by cardFace(). Vidu's video is the photo
// animated, so a still object keeps its place: the corners map straight onto the video's pixels, and the canvas
// copies the video's framing (as the hand tremor's does).

/**
 * The projective map from the unit square to a quadrilateral (Heckbert): (u, v) in 0-1, corners p0 (0,0),
 * p1 (1,0), p2 (1,1), p3 (0,1) → [x, y].
 */
export function quadMap([p0, p1, p2, p3]) {
  const [x0, y0] = p0, [x1, y1] = p1, [x2, y2] = p2, [x3, y3] = p3;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  let a, b, c, d, e, f, g, h;
  if (Math.abs(sx) < 1e-12 && Math.abs(sy) < 1e-12) {
    [a, b, c, d, e, f, g, h] = [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0];
  } else {
    const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
    const den = dx1 * dy2 - dx2 * dy1;
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
    a = x1 - x0 + g * x1;
    b = x3 - x0 + h * x3;
    c = x0;
    d = y1 - y0 + g * y1;
    e = y3 - y0 + h * y3;
    f = y0;
  }
  return (u, v) => {
    const w = g * u + h * v + 1;
    return [(a * u + b * v + c) / w, (d * u + e * v + f) / w];
  };
}

/** The affine transform (canvas setTransform order) that takes triangle s onto triangle t. */
export function triangleTransform(s, t) {
  const [[sx0, sy0], [sx1, sy1], [sx2, sy2]] = s;
  const [[tx0, ty0], [tx1, ty1], [tx2, ty2]] = t;
  const den = sx0 * (sy1 - sy2) + sx1 * (sy2 - sy0) + sx2 * (sy0 - sy1);
  if (Math.abs(den) < 1e-9) return null;
  return [
    (tx0 * (sy1 - sy2) + tx1 * (sy2 - sy0) + tx2 * (sy0 - sy1)) / den,
    (ty0 * (sy1 - sy2) + ty1 * (sy2 - sy0) + ty2 * (sy0 - sy1)) / den,
    (tx0 * (sx2 - sx1) + tx1 * (sx0 - sx2) + tx2 * (sx1 - sx0)) / den,
    (ty0 * (sx2 - sx1) + ty1 * (sx0 - sx2) + ty2 * (sx1 - sx0)) / den,
    (tx0 * (sx1 * sy2 - sx2 * sy1) + tx1 * (sx2 * sy0 - sx0 * sy2) + tx2 * (sx0 * sy1 - sx1 * sy0)) / den,
    (ty0 * (sx1 * sy2 - sx2 * sy1) + ty1 * (sx2 * sy0 - sx0 * sy2) + ty2 * (sx0 * sy1 - sx1 * sy0)) / den,
  ];
}

/**
 * The card's front face in a photo: the bright, even region around the middle of its box, flood-filled, and its
 * four extreme corners. image: { data (RGBA), width, height }; box: 0-1000 picture coordinates. Returns the
 * corners in 0-1 picture coordinates, or null when no clear card face is there.
 */
export function cardFace(image, box) {
  const { data, width: W, height: H } = image;
  const x0 = Math.max(0, Math.floor((box.xmin / 1000) * W)), x1 = Math.min(W - 1, Math.ceil((box.xmax / 1000) * W));
  const y0 = Math.max(0, Math.floor((box.ymin / 1000) * H)), y1 = Math.min(H - 1, Math.ceil((box.ymax / 1000) * H));
  const lum = (x, y) => {
    const i = (y * W + x) * 4;
    return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  };
  // the seed: the brightest pixel near the box's middle (the card's white face)
  let seed = null, best = -1;
  const cx = (x0 + x1) >> 1, cy = (y0 + y1) >> 1, rx = Math.max(2, (x1 - x0) >> 3), ry = Math.max(2, (y1 - y0) >> 3);
  for (let y = cy - ry; y <= cy + ry; y++) for (let x = cx - rx; x <= cx + rx; x++) {
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    const l = lum(x, y);
    if (l > best) [best, seed] = [l, [x, y]];
  }
  if (!seed || best < 170) return null;
  const seen = new Uint8Array(W * H);
  const stack = [seed];
  seen[seed[1] * W + seed[0]] = 1;
  const pts = [];
  while (stack.length) {
    const [x, y] = stack.pop();
    pts.push([x, y]);
    const l = lum(x, y);
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < x0 || nx > x1 || ny < y0 || ny > y1 || seen[ny * W + nx]) continue;
      const nl = lum(nx, ny);
      if (Math.abs(nl - l) <= 3 && nl >= best - 14) {
        seen[ny * W + nx] = 1;
        stack.push([nx, ny]);
      }
    }
  }
  // too little of the box (not the card) or all of it (no edge found): no face
  const area = (x1 - x0 + 1) * (y1 - y0 + 1);
  if (pts.length < area * 0.15 || pts.length > area * 0.95) return null;
  const pick = (score) => pts.reduce((a, p) => (score(p) > score(a) ? p : a));
  const tl = pick(([x, y]) => -(x + y)), tr = pick(([x, y]) => x - y), br = pick(([x, y]) => x + y), bl = pick(([x, y]) => y - x);
  const r = (v) => Math.round(v * 10000) / 10000;
  return [tl, tr, br, bl].map(([x, y]) => [r(x / W), r(y / H)]);
}

/**
 * The card's face as it looks in a frame: the brightness at a grid of nu x nv points inside the face (inset from
 * its edges), each a 3 x 3 average. image: { data (RGBA), width, height }; face: 0-1 corners.
 */
export function faceSamples({ data, width: W, height: H }, face, nu = 14, nv = 9, inset = 0.14) {
  const map = quadMap(face.map(([x, y]) => [x * W, y * H]));
  const out = new Float32Array(nu * nv);
  let k = 0;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const [x, y] = map(inset + ((1 - 2 * inset) * i) / (nu - 1), inset + ((1 - 2 * inset) * j) / (nv - 1));
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const px = Math.min(W - 1, Math.max(0, Math.round(x) + dx)), py = Math.min(H - 1, Math.max(0, Math.round(y) + dy));
          const o = (py * W + px) * 4;
          sum += 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
        }
      }
      out[k++] = sum / 9;
    }
  }
  return out;
}

/**
 * How much of the card's face is where it was (0-1): the share of samples within tol of the reference, allowing
 * a small overall shift in brightness (the video's exposure drifts a little), but not a big one: the white card is
 * ~233 in the photo, what is behind it 170-205 (her shirt, the table, the wall).
 */
export function facePresence(ref, cur, { tol = 15, maxShift = 5 } = {}) {
  if (!ref || !cur || ref.length !== cur.length || !ref.length) return null;
  const d = Array.from(cur, (c, i) => c - ref[i]).sort((a, b) => a - b);
  const shift = Math.max(-maxShift, Math.min(maxShift, d[d.length >> 1]));
  let ok = 0;
  for (let i = 0; i < ref.length; i++) if (Math.abs(cur[i] - ref[i] - shift) <= tol) ok++;
  return ok / ref.length;
}

/** The picture as it is printed on the card: the item's drawing, centred, on a transparent ground. */
export function cardPicture(item, w = 480, h = 352) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.font = `${Math.round(h * 0.66)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(item.emoji ?? '', w / 2, h / 2 + h * 0.03);
  return c;
}

export class TableCard {
  /** video: the <video> showing the patient; canvas: a layer above it with the same framing. */
  constructor({ video, canvas }) {
    Object.assign(this, { video, canvas });
    this.face = null;
    this.item = null;
    this.shown = false;
    this.onResize = () => this.shown && this.draw();
    video.addEventListener('resize', this.onResize);
    video.addEventListener('loadedmetadata', this.onResize);
  }

  /** The card's corners (0-1 picture coordinates), or null when the photo has no card. */
  setFace(face) {
    this.face = Array.isArray(face) && face.length === 4 ? face : null;
    if (this.shown) this.draw();
  }

  /** Show this item's picture on the card (or the current one again). */
  show(item = this.item) {
    this.item = item;
    if (!this.face || !item) return false;
    this.shown = true;
    this.draw();
    this.canvas.hidden = false;
    this.canvas.classList.remove('off');
    return true;
  }

  /** Hide the picture (Vidu has moved the card off its spot); show() brings the same one back. */
  hide() {
    this.shown = false;
    this.canvas.classList.add('off');
  }

  /** No picture on the card (between items, at the end of a task). */
  clear() {
    this.item = null;
    this.hide();
  }

  draw() {
    const v = this.video, c = this.canvas;
    if (!this.face || !this.item || !v.videoWidth) return;
    if (c.width !== v.videoWidth || c.height !== v.videoHeight) {
      c.width = v.videoWidth;
      c.height = v.videoHeight;
    }
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    const quad = this.face.map(([x, y]) => [x * c.width, y * c.height]);
    // a little inside the card's edges, as a printed picture would be
    const inner = quadMap(quad);
    const m = 0.07;
    const face = [inner(m, m * 1.3), inner(1 - m, m * 1.3), inner(1 - m, 1 - m * 1.3), inner(m, 1 - m * 1.3)];
    warpImage(ctx, cardPicture(this.item), face);
  }

  /** The video's current frame, at most 480 px wide (enough for the card's face), or null before it plays. */
  frame() {
    const v = this.video;
    if (!v.videoWidth || v.readyState < 2) return null;
    const scale = Math.min(1, 480 / v.videoWidth);
    const w = Math.round(v.videoWidth * scale), h = Math.round(v.videoHeight * scale);
    this.grab ??= document.createElement('canvas');
    if (this.grab.width !== w || this.grab.height !== h) Object.assign(this.grab, { width: w, height: h });
    const ctx = this.grab.getContext('2d', { willReadFrequently: true });
    try {
      ctx.drawImage(v, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h);
    } catch {
      return null; // a frame the page may not read
    }
  }

  /** Her head and neck in the picture (0-1 corners), watched to see her lean in to look at the card; or null. */
  setHead(head) {
    this.head = Array.isArray(head) && head.length === 4 ? head : null;
    this.headRef = null;
  }

  /**
   * Remember how the card looks standing on its spot (the video never has the picture in it: that is this canvas),
   * once; and how her head looks now, sitting up (each time an item comes).
   */
  capture() {
    const f = this.frame();
    if (!f) return false;
    if (this.face && !this.ref) this.ref = faceSamples(f, this.face);
    this.headRef = this.head ? faceSamples(f, this.head, 12, 12, 0.08) : null;
    return true;
  }

  /** How much of the card is on its spot, and of her head where it was (0-1 each; facePresence), or null each. */
  readings() {
    const f = this.frame();
    if (!f) return { card: null, head: null };
    return {
      card: this.ref ? facePresence(this.ref, faceSamples(f, this.face)) : null,
      head: this.headRef ? facePresence(this.headRef, faceSamples(f, this.head, 12, 12, 0.08)) : null,
    };
  }

  stop() {
    this.video.removeEventListener('resize', this.onResize);
    this.video.removeEventListener('loadedmetadata', this.onResize);
    this.clear();
  }
}

/**
 * Draw an image onto a quadrilateral in perspective: the quad cut into n x n cells, each cell two triangles
 * drawn with their own affine transform (a canvas has no projective one), clipped a hair wide so no seams show.
 */
export function warpImage(ctx, img, quad, n = 8) {
  const map = quadMap(quad);
  const W = img.width, H = img.height;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u0 = i / n, u1 = (i + 1) / n, v0 = j / n, v1 = (j + 1) / n;
      const s = [[u0 * W, v0 * H], [u1 * W, v0 * H], [u1 * W, v1 * H], [u0 * W, v1 * H]];
      const t = [map(u0, v0), map(u1, v0), map(u1, v1), map(u0, v1)];
      for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]]) {
        const m = triangleTransform([s[a], s[b], s[c]], [t[a], t[b], t[c]]);
        if (!m) continue;
        const tri = [t[a], t[b], t[c]];
        const mx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3, my = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
        ctx.save();
        ctx.beginPath();
        tri.forEach(([x, y], k) => {
          const gx = x + Math.sign(x - mx) * 0.6, gy = y + Math.sign(y - my) * 0.6;
          if (k) ctx.lineTo(gx, gy);
          else ctx.moveTo(gx, gy);
        });
        ctx.closePath();
        ctx.clip();
        ctx.setTransform(...m);
        ctx.drawImage(img, 0, 0);
        ctx.restore();
      }
    }
  }
}
