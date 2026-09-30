// A short, layered salt-and-pepper bob (Maria's reference photos), built around the
// model's own head: the scalp is sampled from the head mesh, the hair hangs straight
// down from the widest point of the skull, ends at the jaw (a little longer at the
// nape), clears the face at a side-swept fringe, and turns under at the tips.
// Three shells (an opaque base and two strand layers) give it depth. The hair is
// parented to the head bone, so it follows every nod and tilt.

import * as THREE from 'three';

const A = 120; // azimuth steps around the head
const V = 48; // steps from the crown to the tips

function strandTexture({ seed, base, strands, alphaBase, tipJitter }) {
  const W = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = W;
  const ctx = c.getContext('2d');
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  if (base) {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, W, W);
  }
  const tones = ['#4f4e4b', '#64625f', '#7a7875', '#8f8d89', '#a4a29e', '#b8b6b2', '#cecdc9', '#e2e1dd'];
  for (let i = 0; i < strands; i++) {
    const x = rnd() * W;
    const tone = tones[Math.min(tones.length - 1, Math.floor(Math.pow(rnd(), 1.15) * tones.length))];
    ctx.strokeStyle = tone;
    ctx.globalAlpha = alphaBase * (0.55 + rnd() * 0.45);
    ctx.lineWidth = 0.5 + rnd() * 1.1;
    const y0 = rnd() * 0.08 * W;
    const y1 = W * (rnd() < 0.35 ? 0.55 + rnd() * 0.4 : 0.9 + rnd() * 0.1); // layered: some strands end early
    const amp = 4 + rnd() * 10;
    const ph = rnd() * 6.28;
    ctx.beginPath();
    ctx.moveTo(x, y0);
    const drift = (rnd() - 0.5) * 30;
    for (let y = y0; y <= y1; y += 20) ctx.lineTo(x + Math.sin(y / 70 + ph) * amp + (y / W) * drift, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // strand layers start a little below the crown, so the crown itself shows the base layer
  if (!base) ctx.clearRect(0, 0, W, W * 0.05);
  // ragged tips: each column ends a little earlier or later
  const img = ctx.getImageData(0, 0, W, W);
  for (let x = 0; x < W; x++) {
    const cut = W * (1 - tipJitter * Math.pow(rnd(), 1.5));
    for (let y = Math.floor(cut); y < W; y++) img.data[(y * W + x) * 4 + 3] = 0;
    // fade over the last few pixels
    for (let k = 1; k <= 18; k++) {
      const y = Math.floor(cut) - k;
      if (y >= 0) img.data[(y * W + x) * 4 + 3] = Math.min(img.data[(y * W + x) * 4 + 3], Math.round((k / 18) * 255));
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** World positions of the vertices drawn with `material` on `mesh` (current pose, skinning applied). */
function groupVertices(mesh, material) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const idx = mats.indexOf(material);
  const geo = mesh.geometry;
  const ids = new Set();
  const index = geo.index;
  for (const g of geo.groups.length ? geo.groups : [{ start: 0, count: index ? index.count : geo.attributes.position.count, materialIndex: 0 }]) {
    if (g.materialIndex !== idx) continue;
    for (let i = g.start; i < g.start + g.count; i++) ids.add(index ? index.getX(i) : i);
  }
  const out = [];
  const v = new THREE.Vector3();
  for (const i of ids) {
    mesh.getVertexPosition(i, v);
    out.push(v.clone().applyMatrix4(mesh.matrixWorld));
  }
  return out;
}

/**
 * Remove the model's own hair cards (Rocketbox's bun) but keep the eyelashes, which share
 * the same material: only triangles within `keepRadius` cm of an eye survive.
 */
function removeHairCards(mesh, material, eyes, keepRadius = 4.5) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const idx = mats.indexOf(material);
  const geo = mesh.geometry;
  if (idx < 0 || !geo.index) return 0;
  const index = geo.index.array;
  const v = new THREE.Vector3();
  const near = (i) => {
    mesh.getVertexPosition(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    return eyes.some((e) => e.distanceTo(v) < keepRadius);
  };
  const out = [];
  const groups = [];
  let removed = 0;
  for (const g of geo.groups) {
    const start = out.length;
    for (let i = g.start; i < g.start + g.count; i += 3) {
      const tri = [index[i], index[i + 1], index[i + 2]];
      if (g.materialIndex === idx && !tri.some(near)) {
        removed++;
        continue;
      }
      out.push(...tri);
    }
    groups.push({ start, count: out.length - start, materialIndex: g.materialIndex });
  }
  geo.setIndex(out);
  geo.clearGroups();
  for (const g of groups) geo.addGroup(g.start, g.count, g.materialIndex);
  return removed;
}

/**
 * @param {import('./avatar3d.js').Avatar3D} avatar  loaded and in its bind pose (standing, facing +Z)
 * @returns {THREE.Group} the hair, already parented to the head bone
 */
export function buildBobHair(avatar, { fringeSide = -1 } = {}) {
  const head = avatar.bones.head;
  let mesh = null;
  avatar.model.traverse((o) => o.isMesh && Array.isArray(o.material) && o.material.includes(avatar.materials.head) && (mesh = o));
  if (!head || !mesh || !avatar.bones.leftEye || !avatar.bones.rightEye) return null;
  avatar.model.updateMatrixWorld(true);
  const eyeL = avatar.worldPos(avatar.bones.leftEye);
  const eyeR = avatar.worldPos(avatar.bones.rightEye);
  const E = eyeL.clone().add(eyeR).multiplyScalar(0.5);

  removeHairCards(mesh, avatar.materials.hair, [eyeL, eyeR]);

  // scalp profile: max distance from a vertical axis through the skull, per azimuth and height
  const verts = groupVertices(mesh, avatar.materials.head).filter((p) => p.y > E.y - 16);
  const scalp = verts.filter((p) => p.y > E.y + 2);
  const zs = scalp.map((p) => p.z);
  const cz = (Math.min(...zs) + Math.max(...zs)) / 2 - 0.8;
  const cx = E.x;
  const yTop = Math.max(...verts.map((p) => p.y)) + 0.3;
  const yLow = E.y - 15;
  // coarse bins (the crown has few vertices); empty bins are interpolated, never left low
  const AS = 48;
  const dy = 1;
  const NY = Math.ceil((yTop - yLow) / dy) + 1;
  const R = Array.from({ length: AS }, () => new Float32Array(NY).fill(NaN));
  for (const p of verts) {
    const a = Math.round(((Math.atan2(p.x - cx, p.z - cz) / (Math.PI * 2) + 1) % 1) * AS) % AS;
    const j = Math.round((yTop - p.y) / dy);
    if (j < 0 || j >= NY) continue;
    const r = Math.hypot(p.x - cx, p.z - cz);
    if (!(r <= R[a][j])) R[a][j] = r;
  }
  for (const col of R) {
    col[0] = Number.isNaN(col[0]) ? 0.5 : col[0];
    for (let j = 1; j < NY; j++) {
      if (!Number.isNaN(col[j])) continue;
      let k = j + 1;
      while (k < NY && Number.isNaN(col[k])) k++;
      const lo = col[j - 1];
      const hi = k < NY ? col[k] : lo;
      for (let m = j; m < k; m++) col[m] = lo + ((hi - lo) * (m - j + 1)) / (k - j + 1);
      j = k;
    }
  }
  // conservative: the largest radius among neighbouring directions, then a light blur
  const M = R.map((col, a) => col.map((_, j) => Math.max(R[(a + AS - 1) % AS][j], R[a][j], R[(a + 1) % AS][j])));
  const Sm = M.map((col, a) => col.map((_, j) => (M[(a + AS - 1) % AS][j] + 2 * M[a][j] + M[(a + 1) % AS][j]) / 4));
  // hang: below the widest point the hair falls straight
  for (const col of Sm) for (let j = 1; j < NY; j++) col[j] = Math.max(col[j], col[j - 1]);
  const radiusAt = (a, y) => {
    const j = Math.min(NY - 1, Math.max(0, (yTop - y) / dy));
    const j0 = Math.floor(j);
    const j1 = Math.min(NY - 1, j0 + 1);
    const t = j - j0;
    const f = (((a % 1) + 1) % 1) * AS;
    const a0 = Math.floor(f) % AS;
    const a1 = (a0 + 1) % AS;
    const w = f - Math.floor(f);
    const at = (ai) => Sm[ai][j0] * (1 - t) + Sm[ai][j1] * t;
    return at(a0) * (1 - w) + at(a1) * w;
  };

  // where each part of the bob ends (angle 0 = the face, + = the patient's left)
  const hairline = E.y + 6.2;
  const yMid = E.y + 1.5; // roughly the centre of the skull
  const jaw = E.y - 9.5;
  const nape = E.y - 11.5;
  const endY = (deg) => {
    const d = Math.abs(deg);
    // side-swept fringe: lower towards `fringeSide` (-1 = the patient's right)
    const sweep = fringeSide < 0 ? smooth(24, -28, deg) : smooth(-24, 28, deg);
    const fringe = hairline - 3.2 * Math.pow(sweep, 0.7) + 0.8 * Math.cos((deg / 34) * Math.PI * 0.5) * (1 - sweep);
    if (d < 34) return fringe;
    if (d < 68) return fringe + (jaw - fringe) * smooth(34, 68, d);
    return jaw + (nape - jaw) * smooth(95, 150, d);
  };

  const group = new THREE.Group();
  group.name = 'hair-bob';
  const layers = [
    { offset: 0.25, extra: 0.0, tex: strandTexture({ seed: 11, base: '#6a6865', strands: 9000, alphaBase: 0.55, tipJitter: 0.05 }), shorten: 1.2 },
    { offset: 0.55, extra: 0.25, tex: strandTexture({ seed: 23, base: null, strands: 26000, alphaBase: 0.9, tipJitter: 0.1 }), shorten: 0.3 },
    { offset: 0.9, extra: 0.45, tex: strandTexture({ seed: 37, base: null, strands: 10000, alphaBase: 0.95, tipJitter: 0.2 }), shorten: -0.4 },
  ];
  for (const L of layers) {
    const pos = [];
    const uv = [];
    for (let i = 0; i <= A; i++) {
      const u = i / A;
      const deg = ((u + 0.5) % 1) * 360 - 180; // -180..180, 0 at the face
      const az = (deg / 180) * Math.PI;
      const y1 = endY(deg) + L.shorten;
      // at the face the hair lies close to the forehead and meets the skin at the hairline
      const front = 1 - smooth(22, 58, Math.abs(deg));
      for (let k = 0; k <= V; k++) {
        const v = k / V;
        const y = yTop - v * (yTop - y1);
        const lift = 0.6 * Math.max(0, 1 - v / 0.45) + 0.4 * Math.sin(Math.PI * Math.min(1, v / 0.7)); // volume at the crown
        const full = 0.9 * Math.pow(v, 1.5) * smooth(40, 95, Math.abs(deg)); // a little fuller at the tips, sides and back
        let thick = L.offset + 0.45 + lift + full + L.extra * v;
        thick *= 1 - 0.8 * front * smooth(0.55, 1, v);
        const under = smooth(0.8, 1, v) * (1 - front); // tips turn under
        // push the hair out along the scalp's normal: upwards at the crown, sideways below it
        const rb = radiusAt(((az / (Math.PI * 2)) + 1) % 1, y);
        const up = Math.max(0, y - yMid);
        const n = Math.hypot(rb, up) || 1;
        const r = rb + thick * (rb / n) - 1.1 * under;
        pos.push(cx + Math.sin(az) * r, y + thick * (up / n) + 0.7 * under, cz + Math.cos(az) * r);
        uv.push(u * 6, 1 - v);
      }
    }
    const index = [];
    for (let i = 0; i < A; i++) for (let k = 0; k < V; k++) {
      const a = i * (V + 1) + k;
      const b = (i + 1) * (V + 1) + k;
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(index);
    geo.computeVertexNormals();
    L.tex.flipY = false;
    const mat = new THREE.MeshPhysicalMaterial({
      map: L.tex,
      alphaTest: 0.42,
      alphaToCoverage: true,
      side: THREE.DoubleSide,
      roughness: 0.62,
      metalness: 0,
      sheen: 0.55,
      sheenRoughness: 0.45,
      sheenColor: new THREE.Color('#e8e6e0'),
    });
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    m.frustumCulled = false;
    group.add(m);
  }

  // world (bind pose) → head-bone space, so the hair moves with the head
  head.updateWorldMatrix(true, false);
  const inv = head.matrixWorld.clone().invert();
  for (const m of group.children) m.geometry.applyMatrix4(inv);
  head.add(group);
  return group;
}
