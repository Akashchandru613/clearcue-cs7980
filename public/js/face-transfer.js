// Photo → 3D avatar: paints a face photo onto a rigged 3D head's texture so
// the person keeps all of the model's blendshape expressions and lip sync.
//
//  1. MediaPipe Face Landmarker finds 478 landmarks on the photo, and on a
//     front render of the avatar's neutral head. Runs locally in the browser.
//  2. A second render writes texture coordinates (UV) per pixel, so every
//     screen pixel of the face knows which head-texture texel it shows.
//  3. Each face triangle (MediaPipe tessellation) maps render pixels to photo
//     pixels; colours are splatted into texture space and feathered at the
//     face oval. Eyes and the inner mouth keep the model's own geometry.
//  4. Skin elsewhere on the head and body is shifted toward the photo's skin
//     tone, and hair is tinted toward the photo's hair colour.

import * as THREE from 'three';

const WASM_BASE = '/vendor/mediapipe/wasm';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const RENDER_SIZE = 2048;

let landmarkerPromise = null;
let mp = null;

async function getLandmarker() {
  landmarkerPromise ??= (async () => {
    mp = await import('/vendor/mediapipe/vision_bundle.mjs');
    const fileset = await mp.FilesetResolver.forVisionTasks(WASM_BASE);
    return mp.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
      runningMode: 'IMAGE',
      numFaces: 1,
    });
  })();
  return landmarkerPromise;
}

// ---- geometry helpers ----------------------------------------------------------

/** Order a set of {start,end} edges that form one or more closed loops. */
export function loopsFromConnections(connections) {
  const adj = new Map();
  for (const { start, end } of connections) {
    (adj.get(start) ?? adj.set(start, []).get(start)).push(end);
    (adj.get(end) ?? adj.set(end, []).get(end)).push(start);
  }
  const seen = new Set();
  const loops = [];
  for (const startNode of adj.keys()) {
    if (seen.has(startNode)) continue;
    const loop = [startNode];
    seen.add(startNode);
    let prev = -1;
    let cur = startNode;
    for (;;) {
      const next = adj.get(cur).find((n) => n !== prev && !seen.has(n));
      if (next === undefined) break;
      loop.push(next);
      seen.add(next);
      prev = cur;
      cur = next;
    }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

export function trianglesFromConnections(connections) {
  const adj = new Map();
  for (const { start, end } of connections) {
    (adj.get(start) ?? adj.set(start, new Set()).get(start)).add(end);
    (adj.get(end) ?? adj.set(end, new Set()).get(end)).add(start);
  }
  const tris = [];
  for (const [a, na] of adj) {
    for (const b of na) {
      if (b <= a) continue;
      for (const c of adj.get(b)) if (c > b && na.has(c)) tris.push([a, b, c]);
    }
  }
  return tris;
}

const polygonArea = (pts) => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
};

/** Rasterise a polygon into a mask (Uint8Array, 1 = inside) with optional dilation in pixels. */
function polygonMask(pts, w, h, dilate = 0) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  ctx.lineJoin = 'round';
  ctx.lineWidth = dilate * 2;
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fill();
  if (dilate > 0) ctx.stroke();
  const data = ctx.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4] > 127 ? 1 : 0;
  return mask;
}

function distanceToPolygon(x, y, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    const ex = ax + t * dx - x;
    const ey = ay + t * dy - y;
    best = Math.min(best, ex * ex + ey * ey);
  }
  return Math.sqrt(best);
}

// ---- colour helpers (linear RGB means are enough for tone matching) ------------

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function sampleMean(data, w, h, cx, cy, r) {
  let n = 0;
  const acc = [0, 0, 0];
  for (let y = Math.max(0, Math.round(cy - r)); y < Math.min(h, Math.round(cy + r)); y++) {
    for (let x = Math.max(0, Math.round(cx - r)); x < Math.min(w, Math.round(cx + r)); x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] < 200) continue;
      acc[0] += toLinear(data[i] / 255);
      acc[1] += toLinear(data[i + 1] / 255);
      acc[2] += toLinear(data[i + 2] / 255);
      n++;
    }
  }
  return n ? acc.map((v) => v / n) : null;
}

function imageToData(img) {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth ?? img.width;
  c.height = img.naturalHeight ?? img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return { canvas: c, ctx, data: ctx.getImageData(0, 0, c.width, c.height), w: c.width, h: c.height };
}

// ---- rendering passes ------------------------------------------------------------

function uvMaterial() {
  const dummy = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  dummy.needsUpdate = true;
  const mat = new THREE.MeshBasicMaterial({ map: dummy, toneMapped: false });
  // 12-bit U and V packed into RGB so a 2048² texture can be addressed exactly.
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      `#include <dithering_fragment>
       vec2 uvc = clamp(vMapUv, 0.0, 1.0);
       float U = floor(uvc.x * 4095.0 + 0.5);
       float V = floor(uvc.y * 4095.0 + 0.5);
       float uh = floor(U / 16.0);
       float ul = U - uh * 16.0;
       float vh = floor(V / 256.0);
       float vl = V - vh * 256.0;
       gl_FragColor = vec4(uh / 255.0, (ul * 16.0 + vh) / 255.0, vl / 255.0, 1.0);`,
    );
  };
  return mat;
}

function renderToPixels(avatar, size, materialOverride) {
  const { renderer, scene, camera } = avatar;
  const target = new THREE.WebGLRenderTarget(size, size, { type: THREE.UnsignedByteType, colorSpace: materialOverride ? THREE.NoColorSpace : THREE.SRGBColorSpace, samples: materialOverride ? 0 : 4 });
  const prev = { target: renderer.getRenderTarget(), clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), tone: renderer.toneMapping, aspect: camera.aspect };
  camera.aspect = 1;
  camera.updateProjectionMatrix();
  const restore = materialOverride ? materialOverride() : null;
  const showExtras = avatar.hideExtras?.();
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, materialOverride ? 0 : 1);
  if (materialOverride) renderer.toneMapping = THREE.NoToneMapping;
  renderer.clear();
  renderer.render(scene, camera);
  const pixels = new Uint8Array(size * size * 4);
  renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
  renderer.setRenderTarget(prev.target);
  renderer.setClearColor(prev.clear, prev.alpha);
  renderer.toneMapping = prev.tone;
  restore?.();
  showExtras?.();
  camera.aspect = prev.aspect;
  camera.updateProjectionMatrix();
  target.dispose();
  // WebGL rows are bottom-up; flip to image order.
  const flipped = new Uint8ClampedArray(pixels.length);
  const row = size * 4;
  for (let y = 0; y < size; y++) flipped.set(pixels.subarray((size - 1 - y) * row, (size - y) * row), y * row);
  return flipped;
}

// ---- main entry --------------------------------------------------------------------

/**
 * @param {import('./avatar3d.js').Avatar3D} avatar  a loaded Rocketbox/GLB avatar
 * @param {HTMLImageElement|HTMLCanvasElement} photo
 * @param {{ matchSkin?: boolean, tintHair?: boolean, detail?: number, onProgress?: (msg: string) => void }} options
 *   detail: 1 = full photo detail on the model's skin; lower values keep more of the original face
 * @returns {Promise<{ texture: THREE.Texture, report: object }>}
 */
export async function buildFaceFromPhoto(avatar, photo, { matchSkin = true, tintHair = true, detail = 1, onProgress = () => {} } = {}) {
  const headMat = avatar.materials?.head;
  const baseMap = avatar.originalHeadMap ?? headMat?.map;
  if (!headMat || !baseMap?.image) throw new Error('This avatar has no head texture to paint onto.');
  avatar.originalHeadMap ??= baseMap;
  avatar.originalBodyMap ??= avatar.materials.body?.map ?? null;

  onProgress('Loading the face detector…');
  const landmarker = await getLandmarker();
  const tris = trianglesFromConnections(mp.FaceLandmarker.FACE_LANDMARKS_TESSELATION);
  const ovalLoop = loopsFromConnections(mp.FaceLandmarker.FACE_LANDMARKS_FACE_OVAL)[0];
  const eyeLoops = [mp.FaceLandmarker.FACE_LANDMARKS_LEFT_EYE, mp.FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE].map((c) => loopsFromConnections(c)[0]);
  const lipLoops = loopsFromConnections(mp.FaceLandmarker.FACE_LANDMARKS_LIPS);

  onProgress('Finding the face in the photo…');
  const photoPx = imageToData(photo);
  const photoLm = landmarker.detect(photoPx.canvas).faceLandmarks?.[0];
  if (!photoLm) throw new Error('No face was found in the photo. Use a clear, front-facing photo with the whole face visible.');
  const P = photoLm.map((p) => [p.x * photoPx.w, p.y * photoPx.h]);

  // Neutral, still, front-facing head for the reference renders
  onProgress('Rendering the 3D head…');
  const saved = { still: avatar.still, emotion: avatar.emotion, motion: avatar.motion, framing: avatar.tuning.framing, state: avatar.state, map: headMat.map };
  avatar.still = true;
  avatar.motion = null;
  avatar.state = 'idle';
  avatar.setEmotion(0);
  headMat.map = baseMap;
  headMat.needsUpdate = true;
  avatar.tuning.framing = 'closeup';
  avatar.frame();
  avatar.settle();

  const S = RENDER_SIZE;
  const colorPx = renderToPixels(avatar, S, null);
  const renderCanvas = document.createElement('canvas');
  renderCanvas.width = renderCanvas.height = S;
  renderCanvas.getContext('2d').putImageData(new ImageData(colorPx, S, S), 0, 0);
  const renderLm = landmarker.detect(renderCanvas).faceLandmarks?.[0];

  const mats = avatar.materials;
  const uvMat = uvMaterial();
  const hidden = new THREE.MeshBasicMaterial({ colorWrite: false });
  const uvPx = renderToPixels(avatar, S, () => {
    const swaps = [];
    avatar.model.traverse((o) => {
      if (!o.isMesh) return;
      const orig = o.material;
      swaps.push([o, orig]);
      const map = (m) => (m === mats.head ? uvMat : hidden);
      o.material = Array.isArray(orig) ? orig.map(map) : map(orig);
    });
    return () => swaps.forEach(([o, m]) => (o.material = m));
  });

  // restore the avatar
  Object.assign(avatar, { still: saved.still, emotion: saved.emotion, motion: saved.motion, state: saved.state });
  avatar.tuning.framing = saved.framing;
  headMat.map = saved.map;
  avatar.frame();

  if (!renderLm) throw new Error('Could not find landmarks on the 3D head render, so the photo cannot be aligned.');
  const R = renderLm.map((p) => [p.x * S, p.y * S]);

  onProgress('Mapping the photo onto the face…');
  const tex = imageToData(baseMap.image);
  const TW = tex.w;
  const TH = tex.h;
  // Per texel: splat-weighted photo colour, splat-weighted feather, and splat weight.
  const acc = new Float32Array(TW * TH * 3);
  const facc = new Float32Array(TW * TH);
  const wsum = new Float32Array(TW * TH);

  const oval = ovalLoop.map((i) => R[i]);
  const ovalMask = polygonMask(oval, S, S, 0);
  const exclude = new Uint8Array(S * S);
  const faceScale = Math.sqrt(polygonArea(oval));
  for (const loop of eyeLoops) {
    const m = polygonMask(loop.map((i) => R[i]), S, S, faceScale * 0.012);
    for (let i = 0; i < m.length; i++) exclude[i] |= m[i];
  }
  if (lipLoops.length >= 2) {
    const inner = lipLoops.reduce((a, b) => (polygonArea(a.map((i) => R[i])) < polygonArea(b.map((i) => R[i])) ? a : b));
    const m = polygonMask(inner.map((i) => R[i]), S, S, faceScale * 0.004);
    for (let i = 0; i < m.length; i++) exclude[i] |= m[i];
  }
  const feather = faceScale * 0.07;
  const pd = photoPx.data.data;
  const samplePhoto = (x, y, out) => {
    const x0 = Math.max(0, Math.min(photoPx.w - 2, Math.floor(x)));
    const y0 = Math.max(0, Math.min(photoPx.h - 2, Math.floor(y)));
    const fx = x - x0;
    const fy = y - y0;
    for (let c = 0; c < 3; c++) {
      const i00 = (y0 * photoPx.w + x0) * 4 + c;
      const top = pd[i00] * (1 - fx) + pd[i00 + 4] * fx;
      const bottom = pd[i00 + photoPx.w * 4] * (1 - fx) + pd[i00 + photoPx.w * 4 + 4] * fx;
      out[c] = top * (1 - fy) + bottom * fy;
    }
  };

  const rgb = [0, 0, 0];
  let painted = 0;
  for (const [a, b, c] of tris) {
    const [ax, ay] = R[a];
    const [bx, by] = R[b];
    const [cx, cy] = R[c];
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-6) continue;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxX = Math.min(S - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxY = Math.min(S - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const l1 = ((by - cy) * (x + 0.5 - cx) + (cx - bx) * (y + 0.5 - cy)) / det;
        const l2 = ((cy - ay) * (x + 0.5 - cx) + (ax - cx) * (y + 0.5 - cy)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-4 || l2 < -1e-4 || l3 < -1e-4) continue;
        const pi = y * S + x;
        if (!ovalMask[pi] || exclude[pi] || uvPx[pi * 4 + 3] < 255) continue;
        const U = uvPx[pi * 4] * 16 + (uvPx[pi * 4 + 1] >> 4);
        const V = (uvPx[pi * 4 + 1] & 15) * 256 + uvPx[pi * 4 + 2];
        const tx = (U / 4095) * (TW - 1);
        const ty = (1 - V / 4095) * (TH - 1);
        const w = Math.min(1, distanceToPolygon(x, y, oval) / feather);
        samplePhoto(l1 * P[a][0] + l2 * P[b][0] + l3 * P[c][0], l1 * P[a][1] + l2 * P[b][1] + l3 * P[c][1], rgb);
        // bilinear splat into the texture
        const x0 = Math.floor(tx);
        const y0 = Math.floor(ty);
        const fx = tx - x0;
        const fy = ty - y0;
        for (const [dx, dy, k] of [
          [0, 0, (1 - fx) * (1 - fy)],
          [1, 0, fx * (1 - fy)],
          [0, 1, (1 - fx) * fy],
          [1, 1, fx * fy],
        ]) {
          const ti = (y0 + dy) * TW + (x0 + dx);
          if (ti < 0 || ti >= TW * TH) continue;
          acc[ti * 3] += rgb[0] * k;
          acc[ti * 3 + 1] += rgb[1] * k;
          acc[ti * 3 + 2] += rgb[2] * k;
          facc[ti] += w * k;
          wsum[ti] += k;
        }
        painted++;
      }
    }
  }
  if (painted < 1000) throw new Error('The photo could not be mapped onto this head (too few face pixels).');

  // Normalise, then fill small holes between splats (the texture is denser than the render in places).
  onProgress('Blending…');
  const covered = new Uint8Array(TW * TH);
  const colorOut = new Float32Array(TW * TH * 3);
  const featherMap = new Float32Array(TW * TH);
  for (let i = 0; i < TW * TH; i++) {
    if (wsum[i] > 0.05) {
      const inv = 1 / wsum[i];
      colorOut[i * 3] = acc[i * 3] * inv;
      colorOut[i * 3 + 1] = acc[i * 3 + 1] * inv;
      colorOut[i * 3 + 2] = acc[i * 3 + 2] * inv;
      featherMap[i] = facc[i] * inv;
      covered[i] = 1;
    }
  }
  for (let pass = 0; pass < 4; pass++) {
    const filled = [];
    for (let y = 1; y < TH - 1; y++) {
      for (let x = 1; x < TW - 1; x++) {
        const i = y * TW + x;
        if (covered[i]) continue;
        let n = 0;
        let r = 0;
        let g = 0;
        let b = 0;
        let f = 0;
        for (const j of [i - 1, i + 1, i - TW, i + TW]) {
          if (!covered[j]) continue;
          r += colorOut[j * 3];
          g += colorOut[j * 3 + 1];
          b += colorOut[j * 3 + 2];
          f += featherMap[j];
          n++;
        }
        // Only fill pixels mostly surrounded by paint: closes gaps without growing the edge.
        if (n >= 3) filled.push([i, r / n, g / n, b / n, f / n]);
      }
    }
    for (const [i, r, g, b, f] of filled) {
      colorOut[i * 3] = r;
      colorOut[i * 3 + 1] = g;
      colorOut[i * 3 + 2] = b;
      featherMap[i] = f;
      covered[i] = 1;
    }
    if (!filled.length) break;
  }

  // Skin tone: photo cheeks/forehead vs base texture at the same landmarks
  const skinIds = [50, 280, 151, 9, 205, 425];
  const photoFaceScale = Math.sqrt(polygonArea(ovalLoop.map((i) => P[i])));
  const photoSkin = averageColors(skinIds.map((id) => sampleMean(pd, photoPx.w, photoPx.h, P[id][0], P[id][1], photoFaceScale * 0.03)));
  // Compare like with like: the photo against a *render* of the head (both lit and tone-mapped).
  const renderSkin = averageColors(skinIds.map((id) => sampleMean(colorPx, S, S, R[id][0], R[id][1], faceScale * 0.03)));
  const baseSkin = averageColors(
    skinIds.map((id) => {
      const [x, y] = R[id].map(Math.round);
      const pi = y * S + x;
      if (uvPx[pi * 4 + 3] < 255) return null;
      const U = uvPx[pi * 4] * 16 + (uvPx[pi * 4 + 1] >> 4);
      const V = (uvPx[pi * 4 + 1] & 15) * 256 + uvPx[pi * 4 + 2];
      return sampleMean(tex.data.data, TW, TH, (U / 4095) * TW, (1 - V / 4095) * TH, 10);
    }),
  );
  // Hue/saturation of the skin follow the photo fully; brightness only partly, because
  // photo exposure varies far more than real skin tone does.
  let gain = [1, 1, 1];
  if (photoSkin && renderSkin) {
    const ratio = photoSkin.map((v, c) => v / Math.max(1e-4, renderSkin[c]));
    const lum = 0.2126 * ratio[0] + 0.7152 * ratio[1] + 0.0722 * ratio[2];
    gain = ratio.map((r) => Math.min(1.6, Math.max(0.6, (r / lum) * lum ** 0.6)));
  }

  // Base skin, tone-shifted toward the photo
  const out = tex.ctx.getImageData(0, 0, TW, TH);
  const od = out.data;
  const baseShifted = new Float32Array(TW * TH * 3);
  for (let i = 0; i < TW * TH; i++) {
    let base = [od[i * 4], od[i * 4 + 1], od[i * 4 + 2]];
    if (matchSkin && baseSkin) base = shiftSkin(base, baseSkin, gain);
    baseShifted[i * 3] = base[0];
    baseShifted[i * 3 + 1] = base[1];
    baseShifted[i * 3 + 2] = base[2];
  }

  // Detail transfer: photo / blur(photo) carries features, brows, lips and wrinkles
  // without the photo's own lighting; blur(base) supplies smooth skin that already
  // matches the rest of the head, so there is no seam and no doubled shading.
  const blurR = Math.max(6, Math.round(TW * 0.012));
  const mask = new Float32Array(TW * TH);
  for (let i = 0; i < TW * TH; i++) mask[i] = covered[i];
  const photoLow = maskedBlur(colorOut, mask, TW, TH, blurR);
  const baseLow = maskedBlur(baseShifted, mask, TW, TH, blurR);
  for (let i = 0; i < TW * TH; i++) {
    if (!covered[i]) {
      od[i * 4] = baseShifted[i * 3];
      od[i * 4 + 1] = baseShifted[i * 3 + 1];
      od[i * 4 + 2] = baseShifted[i * 3 + 2];
      continue;
    }
    const f = featherMap[i];
    for (let c = 0; c < 3; c++) {
      const k = i * 3 + c;
      const ratio = Math.min(2.5, Math.max(0.3, (colorOut[k] + 2) / (photoLow[k] + 2)));
      const detailed = (baseLow[k] * ratio * detail + baseShifted[k] * (1 - detail));
      od[i * 4 + c] = Math.round(Math.min(255, baseShifted[k] * (1 - f) + detailed * f));
    }
  }
  tex.ctx.putImageData(out, 0, 0);
  const headTexture = new THREE.CanvasTexture(tex.canvas);
  headTexture.colorSpace = THREE.SRGBColorSpace;
  headTexture.flipY = baseMap.flipY;
  headTexture.anisotropy = 8;
  headMat.map = headTexture;
  headMat.needsUpdate = true;

  // Body skin (neck, hands) follows the same tone shift
  if (matchSkin && baseSkin && avatar.originalBodyMap?.image) {
    const body = imageToData(avatar.originalBodyMap.image);
    const bd = body.ctx.getImageData(0, 0, body.w, body.h);
    for (let i = 0; i < bd.data.length; i += 4) {
      const s = shiftSkin([bd.data[i], bd.data[i + 1], bd.data[i + 2]], baseSkin, gain);
      bd.data[i] = s[0];
      bd.data[i + 1] = s[1];
      bd.data[i + 2] = s[2];
    }
    body.ctx.putImageData(bd, 0, 0);
    const bodyTexture = new THREE.CanvasTexture(body.canvas);
    bodyTexture.colorSpace = THREE.SRGBColorSpace;
    bodyTexture.flipY = avatar.originalBodyMap.flipY;
    avatar.materials.body.map = bodyTexture;
    avatar.materials.body.needsUpdate = true;
  }

  // Hair colour: sample above the forehead, ignoring skin- and background-coloured pixels,
  // then recolour the hair texture while keeping its strand-level light and dark pattern.
  let hairColor = null;
  const hairMap = avatar.originalHairMap ?? avatar.materials.hair?.map;
  if (tintHair && hairMap?.image) {
    avatar.originalHairMap ??= hairMap;
    hairColor = estimateHairColor(pd, photoPx.w, photoPx.h, P, photoSkin);
    if (hairColor) {
      const recolored = recolorHair(hairMap.image, hairColor);
      const hairTexture = new THREE.CanvasTexture(recolored);
      hairTexture.colorSpace = THREE.SRGBColorSpace;
      hairTexture.flipY = hairMap.flipY;
      avatar.materials.hair.map = hairTexture;
      avatar.materials.hair.needsUpdate = true;
    }
  }

  return {
    texture: headTexture,
    report: {
      triangles: tris.length,
      paintedPixels: painted,
      skinGain: gain.map((g) => +g.toFixed(3)),
      photoSkin: photoSkin?.map((v) => Math.round(toSrgb(v) * 255)) ?? null,
      renderSkin: renderSkin?.map((v) => Math.round(toSrgb(v) * 255)) ?? null,
      hairColor: hairColor ? `rgb(${hairColor.map((v) => Math.round(toSrgb(v) * 255)).join(', ')})` : null,
    },
  };
}

function estimateHairColor(pd, w, h, P, photoSkinLin) {
  const top = P[10];
  const chin = P[152];
  const up = [top[0] - chin[0], top[1] - chin[1]];
  const faceH = Math.hypot(up[0], up[1]);
  up[0] /= faceH;
  up[1] /= faceH;
  const right = [-up[1], up[0]];
  const corner = averageColors([
    sampleMean(pd, w, h, w * 0.04, h * 0.04, Math.max(4, w * 0.02)),
    sampleMean(pd, w, h, w * 0.96, h * 0.04, Math.max(4, w * 0.02)),
  ]);
  const toSrgb255 = (lin) => lin.map((v) => toSrgb(v) * 255);
  const skin = photoSkinLin ? toSrgb255(photoSkinLin) : null;
  const bg = corner ? toSrgb255(corner) : null;
  const picks = [];
  for (const angle of [-0.9, -0.45, 0, 0.45, 0.9]) {
    for (const dist of [0.16, 0.24, 0.32]) {
      const dx = up[0] * Math.cos(angle) + right[0] * Math.sin(angle);
      const dy = up[1] * Math.cos(angle) + right[1] * Math.sin(angle);
      const lin = sampleMean(pd, w, h, top[0] + dx * dist * faceH, top[1] + dy * dist * faceH, faceH * 0.02);
      if (!lin) continue;
      const c = toSrgb255(lin);
      const far = (ref) => !ref || Math.hypot(c[0] - ref[0], c[1] - ref[1], c[2] - ref[2]) > 38;
      if (far(skin) && far(bg)) picks.push(lin);
    }
  }
  if (picks.length < 2) return null;
  return [0, 1, 2].map((ch) => picks.map((p) => p[ch]).sort((a, b) => a - b)[Math.floor(picks.length / 2)]);
}

/** Recolour a hair/opacity texture to `targetLin` (linear RGB), preserving per-texel luminance contrast. */
function recolorHair(img, targetLin) {
  const { canvas, ctx, data, w, h } = imageToData(img);
  const d = data.data;
  const lumOf = (i) => 0.2126 * toLinear(d[i] / 255) + 0.7152 * toLinear(d[i + 1] / 255) + 0.0722 * toLinear(d[i + 2] / 255);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < w * h * 4; i += 16) {
    if (d[i + 3] < 200) continue;
    sum += lumOf(i);
    n++;
  }
  const meanLum = n ? sum / n : 0.2;
  for (let i = 0; i < w * h * 4; i += 4) {
    const rel = Math.min(3, lumOf(i) / Math.max(1e-4, meanLum));
    for (let c = 0; c < 3; c++) d[i + c] = Math.round(toSrgb(Math.min(1, targetLin[c] * rel)) * 255);
  }
  ctx.putImageData(data, 0, 0);
  return canvas;
}

/** Restore the avatar's original textures and hair colour. */
export function resetFace(avatar) {
  if (avatar.originalHeadMap) {
    avatar.materials.head.map = avatar.originalHeadMap;
    avatar.materials.head.needsUpdate = true;
  }
  if (avatar.originalBodyMap) {
    avatar.materials.body.map = avatar.originalBodyMap;
    avatar.materials.body.needsUpdate = true;
  }
  if (avatar.originalHairMap) {
    avatar.materials.hair.map = avatar.originalHairMap;
    avatar.materials.hair.needsUpdate = true;
  }
}

/** Box blur ×3 (≈ Gaussian) of an RGB float buffer, normalised by a mask so outside pixels don't leak in. */
function maskedBlur(rgb, mask, w, h, r) {
  const num = new Float32Array(rgb.length);
  const den = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    den[i] = mask[i];
    for (let c = 0; c < 3; c++) num[i * 3 + c] = rgb[i * 3 + c] * mask[i];
  }
  const tmp1 = new Float32Array(Math.max(w, h) * 3);
  const tmp2 = new Float32Array(Math.max(w, h));
  const blurLine = (get, set, len, channels, buf) => {
    for (let c = 0; c < channels; c++) {
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += get(Math.min(len - 1, Math.max(0, i)), c);
      for (let i = 0; i < len; i++) {
        buf[i * channels + c] = sum / (2 * r + 1);
        sum += get(Math.min(len - 1, i + r + 1), c) - get(Math.max(0, i - r), c);
      }
    }
    for (let i = 0; i < len; i++) for (let c = 0; c < channels; c++) set(i, c, buf[i * channels + c]);
  };
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      blurLine((x, c) => num[(row + x) * 3 + c], (x, c, v) => (num[(row + x) * 3 + c] = v), w, 3, tmp1);
      blurLine((x) => den[row + x], (x, c, v) => (den[row + x] = v), w, 1, tmp2);
    }
    for (let x = 0; x < w; x++) {
      blurLine((y, c) => num[(y * w + x) * 3 + c], (y, c, v) => (num[(y * w + x) * 3 + c] = v), h, 3, tmp1);
      blurLine((y) => den[y * w + x], (y, c, v) => (den[y * w + x] = v), h, 1, tmp2);
    }
  }
  const out = new Float32Array(rgb.length);
  for (let i = 0; i < mask.length; i++) {
    const d = den[i] > 1e-4 ? den[i] : 1;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = den[i] > 1e-4 ? num[i * 3 + c] / d : rgb[i * 3 + c];
  }
  return out;
}

function averageColors(list) {
  const valid = list.filter(Boolean);
  if (!valid.length) return null;
  return [0, 1, 2].map((c) => valid.reduce((s, v) => s + v[c], 0) / valid.length);
}

/** Multiply linear RGB by `gain`, weighted by how skin-like the texel is (closeness to baseSkin). */
function shiftSkin([r, g, b], baseSkin, gain) {
  const lin = [toLinear(r / 255), toLinear(g / 255), toLinear(b / 255)];
  const sum = lin[0] + lin[1] + lin[2] + 1e-4;
  const bs = baseSkin[0] + baseSkin[1] + baseSkin[2] + 1e-4;
  // chromaticity distance + loose brightness tolerance
  const dc = Math.hypot(lin[0] / sum - baseSkin[0] / bs, lin[1] / sum - baseSkin[1] / bs);
  const dl = Math.abs(Math.log((sum + 0.02) / (bs + 0.02)));
  const w = Math.exp(-((dc / 0.09) ** 2)) * Math.exp(-((dl / 1.8) ** 2));
  return lin.map((v, c) => Math.round(Math.min(1, toSrgb(Math.min(1, v * (1 + (gain[c] - 1) * w)))) * 255));
}
