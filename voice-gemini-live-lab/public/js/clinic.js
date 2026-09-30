// A speech-language therapy room for the 3D patient: the patient sits in a chair
// at a table with assessment materials, visual aids on the wall behind. Everything
// is built from primitives and canvas-drawn textures (no downloads).
// Units are centimetres; the patient faces +Z (towards the clinician/camera),
// +X is the patient's left. The origin is on the floor under the patient's hips.

import * as THREE from 'three';

export const CLINIC = {
  seatHeight: 45, // top of the chair cushion
  tableHeight: 74, // top of the table
  tableNear: 20, // table edge nearest the patient (z)
  tableFar: 94, // table edge nearest the clinician (z)
  tableHalfWidth: 64,
  wallZ: -105,
};

const FONT = '"Helvetica Neue", Arial, sans-serif';
const EMOJI = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';

function canvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function roundRect(ctx, x, y, w, h, r, fill, stroke) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

function text(ctx, s, x, y, size, color = '#1f2a33', weight = 600, align = 'center', font = FONT) {
  ctx.font = `${weight} ${size}px ${font}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(s, x, y);
}

function noise(ctx, w, h, amount, alpha = 0.06, seed = 1) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < amount; i++) {
    const v = Math.floor(rnd() * 255);
    ctx.fillStyle = `rgba(${v},${v},${v},${alpha})`;
    ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2);
  }
}

const mat = (opts) => new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0, ...opts });

function box(w, h, d, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  return m;
}

/** A flat card lying on the table (or hung on the wall when `wall` is set). */
function card(w, h, texture, { x = 0, y = 0, z = 0, rot = 0, thickness = 0.15, wall = false, back = '#ffffff' } = {}) {
  const g = new THREE.Group();
  const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat({ map: texture, roughness: 0.55 }));
  const slab = new THREE.Mesh(new THREE.BoxGeometry(w, h, thickness), mat({ color: back, roughness: 0.7 }));
  face.position.z = thickness / 2 + 0.01;
  g.add(slab, face);
  if (wall) {
    g.position.set(x, y, z + thickness / 2);
    g.rotation.z = rot;
  } else {
    g.rotation.x = -Math.PI / 2;
    g.rotation.z = rot;
    g.position.set(x, y + thickness / 2, z);
  }
  return g;
}

// ---- textures ------------------------------------------------------------------------

const PICTOGRAMS = [
  ['YES', '👍', '#d9f2dd'],
  ['NO', '👎', '#f8d9d6'],
  ['HELP', '🙋', '#fff1c7'],
  ['DRINK', '🥤', '#dbeaf8'],
  ['EAT', '🍽️', '#dbeaf8'],
  ['TOILET', '🚻', '#dbeaf8'],
  ['PAIN', '🤕', '#f8d9d6'],
  ['TIRED', '😴', '#e8e0f5'],
  ['FAMILY', '👨‍👩‍👧', '#fff1c7'],
  ['HOME', '🏠', '#fff1c7'],
  ['DOCTOR', '🧑‍⚕️', '#d9f2dd'],
  ['WAIT', '✋', '#e8e0f5'],
];

const communicationBoard = () =>
  canvas(768, 960, (ctx, w, h) => {
    roundRect(ctx, 0, 0, w, h, 24, '#ffffff');
    roundRect(ctx, 0, 0, w, 120, 24, '#2f6f8f');
    ctx.fillRect(0, 60, w, 60);
    text(ctx, 'COMMUNICATION BOARD', w / 2, 62, 46, '#ffffff', 700);
    const cols = 3;
    const cw = (w - 60) / cols;
    const ch = (h - 160) / 4;
    PICTOGRAMS.forEach(([label, icon, bg], i) => {
      const x = 30 + (i % cols) * cw;
      const y = 140 + Math.floor(i / cols) * ch;
      roundRect(ctx, x + 8, y + 8, cw - 16, ch - 16, 18, bg, '#9aa9b4');
      text(ctx, icon, x + cw / 2, y + ch / 2 - 18, 92, '#000', 400, 'center', EMOJI);
      text(ctx, label, x + cw / 2, y + ch - 36, 36, '#1f2a33', 700);
    });
  });

const feelingsScale = () =>
  canvas(1024, 640, (ctx, w, h) => {
    roundRect(ctx, 0, 0, w, h, 24, '#ffffff');
    text(ctx, 'HOW DO YOU FEEL?', w / 2, 70, 54, '#2f6f8f', 800);
    const faces = [['😀', '0', '#4caf50'], ['🙂', '2', '#8bc34a'], ['😐', '4', '#ffc107'], ['🙁', '6', '#ff9800'], ['😣', '8', '#f4511e'], ['😭', '10', '#d32f2f']];
    const cw = (w - 80) / faces.length;
    faces.forEach(([f, n, c], i) => {
      const x = 40 + i * cw + cw / 2;
      text(ctx, f, x, 260, 120, '#000', 400, 'center', EMOJI);
      roundRect(ctx, x - cw / 2 + 10, 380, cw - 20, 60, 12, c);
      text(ctx, n, x, 411, 40, '#ffffff', 800);
    });
    text(ctx, 'no hurt  ·  a little  ·  more  ·  a lot  ·  worst', w / 2, 520, 34, '#44525e', 500);
  });

const orientationBoard = () =>
  canvas(1024, 720, (ctx, w, h) => {
    roundRect(ctx, 0, 0, w, h, 18, '#f7f7f4');
    ctx.lineWidth = 14;
    roundRect(ctx, 7, 7, w - 14, h - 14, 14, null, '#9a8b73');
    const d = new Date();
    const day = d.toLocaleDateString('en-US', { weekday: 'long' });
    const date = d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    text(ctx, 'TODAY IS', w / 2, 90, 50, '#2f6f8f', 800);
    text(ctx, day, w / 2, 210, 96, '#1f2a33', 800);
    text(ctx, date, w / 2, 320, 60, '#1f2a33', 600);
    ctx.fillStyle = '#d7dee3';
    ctx.fillRect(80, 390, w - 160, 4);
    text(ctx, 'Place:  Speech Therapy Clinic', w / 2, 470, 46, '#1f2a33', 600);
    text(ctx, 'Weather:  ☀️  Sunny', w / 2, 560, 46, '#1f2a33', 600, 'center', `${FONT}, ${EMOJI}`);
    text(ctx, 'Therapist:  ____________', w / 2, 645, 40, '#44525e', 500);
  });

const alphabetBoard = () =>
  canvas(1024, 680, (ctx, w, h) => {
    roundRect(ctx, 0, 0, w, h, 26, '#fffef6');
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const cols = 7;
    const cw = (w - 60) / cols;
    const ch = (h - 170) / 4;
    for (let i = 0; i < letters.length; i++) {
      const x = 30 + (i % cols) * cw;
      const y = 30 + Math.floor(i / cols) * ch;
      roundRect(ctx, x + 6, y + 6, cw - 12, ch - 12, 12, '#ffffff', '#c9c3a8');
      text(ctx, letters[i], x + cw / 2, y + ch / 2 + 3, 84, '#1f2a33', 700);
    }
    const y = h - 120;
    roundRect(ctx, 30, y, 300, 90, 16, '#d9f2dd');
    text(ctx, 'YES', 180, y + 46, 54, '#1e6b33', 800);
    roundRect(ctx, w - 330, y, 300, 90, 16, '#f8d9d6');
    text(ctx, 'NO', w - 180, y + 46, 54, '#9b2c1f', 800);
    roundRect(ctx, 360, y, w - 720, 90, 16, '#e6edf3');
    text(ctx, 'SPACE · DELETE', w / 2, y + 46, 38, '#2f4a5c', 700);
  });

const numberCard = (n) =>
  canvas(256, 352, (ctx, w, h) => {
    roundRect(ctx, 0, 0, w, h, 22, '#ffffff');
    ctx.lineWidth = 8;
    roundRect(ctx, 6, 6, w - 12, h - 12, 18, null, '#3d7ea6');
    text(ctx, String(n), w / 2, h / 2 - 20, n === 10 ? 150 : 190, '#1f2a33', 800);
    // dots: a visual count aid under the numeral
    const dots = n;
    const r = 9;
    const per = Math.min(dots, 5);
    for (let i = 0; i < dots; i++) {
      const row = Math.floor(i / 5);
      const col = i % 5;
      const x = w / 2 + (col - (per - 1) / 2) * 26;
      const y = h - 70 + row * 26 - (dots > 5 ? 12 : 0);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#e07a3f';
      ctx.fill();
    }
  });

const pictureCard = (emoji, word) =>
  canvas(512, 640, (ctx, w, h) => {
    roundRect(ctx, 0, 0, w, h, 26, '#ffffff');
    ctx.lineWidth = 6;
    roundRect(ctx, 14, 14, w - 28, h - 28, 20, null, '#d6dde2');
    text(ctx, emoji, w / 2, h / 2 - 40, 300, '#000', 400, 'center', EMOJI);
    if (word) text(ctx, word, w / 2, h - 80, 54, '#5b6873', 600);
  });

const yesNoCard = () =>
  canvas(1024, 480, (ctx, w, h) => {
    roundRect(ctx, 0, 0, w / 2, h, 30, '#3f9d58');
    roundRect(ctx, w / 2, 0, w / 2, h, 30, '#cf4b3a');
    ctx.fillStyle = '#3f9d58';
    ctx.fillRect(w / 2 - 40, 0, 40, h);
    ctx.fillStyle = '#cf4b3a';
    ctx.fillRect(w / 2, 0, 40, h);
    text(ctx, '✓', w / 4, h / 2 - 50, 200, '#ffffff', 800);
    text(ctx, 'YES', w / 4, h - 90, 100, '#ffffff', 800);
    text(ctx, '✗', (3 * w) / 4, h / 2 - 50, 200, '#ffffff', 800);
    text(ctx, 'NO', (3 * w) / 4, h - 90, 100, '#ffffff', 800);
  });

const assessmentForm = () =>
  canvas(768, 1024, (ctx, w, h) => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    text(ctx, 'APHASIA ASSESSMENT — SCORE SHEET', w / 2, 70, 30, '#1f2a33', 800);
    text(ctx, 'Patient: ____________   Date: ________', w / 2, 120, 24, '#44525e', 500);
    const sections = ['1. Spontaneous speech', '2. Auditory comprehension', '3. Repetition', '4. Naming (confrontation)', '5. Automatic speech: count 1–10', '6. Reading / writing'];
    let y = 190;
    for (const s of sections) {
      text(ctx, s, 50, y, 26, '#1f2a33', 700, 'left');
      for (let i = 0; i < 2; i++) {
        y += 46;
        ctx.fillStyle = '#c3ccd3';
        ctx.fillRect(50, y, w - 220, 2);
        for (let k = 0; k < 3; k++) {
          ctx.strokeStyle = '#7b8a96';
          ctx.lineWidth = 2;
          ctx.strokeRect(w - 150 + k * 36, y - 26, 24, 24);
        }
      }
      y += 70;
    }
    // a few pencil ticks so it reads as in use
    ctx.strokeStyle = '#3b4a8c';
    ctx.lineWidth = 4;
    for (const [x, yy] of [[w - 146, 210], [w - 110, 256], [w - 146, 372]]) {
      ctx.beginPath();
      ctx.moveTo(x, yy + 12);
      ctx.lineTo(x + 8, yy + 20);
      ctx.lineTo(x + 22, yy + 2);
      ctx.stroke();
    }
  });

const tabletScreen = () =>
  canvas(1024, 720, (ctx, w, h) => {
    ctx.fillStyle = '#f2f6f9';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#2f6f8f';
    ctx.fillRect(0, 0, w, 90);
    text(ctx, 'I want…', 40, 46, 44, '#ffffff', 700, 'left');
    const items = [['☕', 'coffee'], ['💧', 'water'], ['🛏️', 'rest'], ['📞', 'call'], ['👩‍👧', 'daughter'], ['🚶', 'walk'], ['🍞', 'bread'], ['❓', 'help']];
    const cols = 4;
    const cw = (w - 40) / cols;
    const ch = (h - 120) / 2;
    items.forEach(([e, l], i) => {
      const x = 20 + (i % cols) * cw;
      const y = 105 + Math.floor(i / cols) * ch;
      roundRect(ctx, x + 8, y + 8, cw - 16, ch - 16, 22, '#ffffff', '#b9c7d1');
      text(ctx, e, x + cw / 2, y + ch / 2 - 30, 120, '#000', 400, 'center', EMOJI);
      text(ctx, l, x + cw / 2, y + ch - 48, 40, '#1f2a33', 600);
    });
  });

const shelfLabel = (t, color) =>
  canvas(128, 512, (ctx, w, h) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-Math.PI / 2);
    text(ctx, t, 0, 0, 46, '#ffffff', 700);
    ctx.restore();
  });

const floorTexture = () => {
  const t = canvas(1024, 1024, (ctx, w, h) => {
    ctx.fillStyle = '#c9c4ba';
    ctx.fillRect(0, 0, w, h);
    noise(ctx, w, h, 24000, 0.05, 7);
    ctx.strokeStyle = 'rgba(90,80,70,0.18)';
    ctx.lineWidth = 2;
    for (let i = 0; i <= 4; i++) {
      ctx.beginPath();
      ctx.moveTo(i * (w / 4), 0);
      ctx.lineTo(i * (w / 4), h);
      ctx.moveTo(0, i * (h / 4));
      ctx.lineTo(w, i * (h / 4));
      ctx.stroke();
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(4, 4);
  return t;
};

const wallTexture = () => {
  const t = canvas(512, 512, (ctx, w, h) => {
    ctx.fillStyle = '#e8e6df';
    ctx.fillRect(0, 0, w, h);
    noise(ctx, w, h, 9000, 0.025, 3);
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 3);
  return t;
};

const woodTexture = () =>
  canvas(512, 512, (ctx, w, h) => {
    ctx.fillStyle = '#c89f73';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 90; i++) {
      ctx.strokeStyle = `rgba(110,70,35,${0.05 + Math.random() * 0.08})`;
      ctx.lineWidth = 1 + Math.random() * 3;
      ctx.beginPath();
      const y = Math.random() * h;
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(w * 0.3, y + Math.random() * 20 - 10, w * 0.6, y + Math.random() * 20 - 10, w, y + Math.random() * 16 - 8);
      ctx.stroke();
    }
  });

// ---- furniture and props -------------------------------------------------------------

function chair() {
  const g = new THREE.Group();
  const frame = mat({ color: '#5d646b', roughness: 0.45, metalness: 0.6 });
  const cushion = mat({ color: '#4f6d86', roughness: 0.75 });
  const s = CLINIC.seatHeight;
  g.add(box(52, 9, 50, cushion, 0, s - 4.5, -2));
  const back = box(50, 50, 8, cushion, 0, s + 30, -29);
  back.rotation.x = -0.12;
  g.add(back);
  for (const x of [-26, 26]) {
    g.add(box(6, 4, 46, cushion, x * 1.08, s + 18, -4)); // armrest pads
    g.add(box(3, 18, 3, frame, x * 1.08, s + 8, 14)); // armrest posts
    for (const z of [-24, 20]) g.add(box(3.2, s - 9, 3.2, frame, x * 0.92, (s - 9) / 2, z));
  }
  return g;
}

function table() {
  const g = new THREE.Group();
  const { tableHeight: h, tableNear: zn, tableFar: zf, tableHalfWidth: hw } = CLINIC;
  const top = mat({ color: '#f4f1ea', roughness: 0.6 });
  const edge = mat({ map: woodTexture(), roughness: 0.55 });
  const leg = mat({ color: '#8d9399', roughness: 0.4, metalness: 0.5 });
  const depth = zf - zn;
  const slab = box(hw * 2, 3, depth, top, 0, h - 1.5, (zn + zf) / 2);
  slab.receiveShadow = true;
  g.add(slab);
  g.add(box(hw * 2 + 0.6, 3.4, 1.4, edge, 0, h - 1.7, zn));
  g.add(box(hw * 2 + 0.6, 3.4, 1.4, edge, 0, h - 1.7, zf));
  for (const x of [-hw + 5, hw - 5]) for (const z of [zn + 6, zf - 6]) g.add(box(4, h - 3, 4, leg, x, (h - 3) / 2, z));
  g.add(box(hw * 2 - 12, 8, 2, leg, 0, h - 8, zf - 6)); // modesty rail on the clinician's side
  return g;
}

function mug(x, z, color = '#e9eef2') {
  const g = new THREE.Group();
  const m = mat({ color, roughness: 0.35 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 3.9, 9.5, 28, 1, true), m);
  body.position.y = 4.75;
  const bottom = new THREE.Mesh(new THREE.CircleGeometry(3.9, 28), m);
  bottom.rotation.x = -Math.PI / 2;
  bottom.position.y = 0.2;
  const coffee = new THREE.Mesh(new THREE.CircleGeometry(3.9, 28), mat({ color: '#5a3b22', roughness: 0.2 }));
  coffee.rotation.x = -Math.PI / 2;
  coffee.position.y = 8;
  const handle = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.7, 10, 20, Math.PI * 1.3), m);
  handle.position.set(4.6, 5, 0);
  handle.rotation.z = -Math.PI * 0.65;
  body.material.side = THREE.DoubleSide;
  g.add(body, bottom, coffee, handle);
  g.position.set(x, CLINIC.tableHeight, z);
  g.rotation.y = 0.6;
  return g;
}

function tissueBox(x, z) {
  const g = new THREE.Group();
  const t = canvas(256, 256, (ctx, w, h) => {
    ctx.fillStyle = '#9fc5d9';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 9; i++) {
      ctx.beginPath();
      ctx.arc(30 + (i % 3) * 95, 40 + Math.floor(i / 3) * 90, 16, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  g.add(box(13, 8, 13, mat({ map: t, roughness: 0.7 }), 0, 4, 0));
  const tissue = new THREE.Mesh(new THREE.ConeGeometry(3.5, 6, 6), mat({ color: '#ffffff', roughness: 0.9 }));
  tissue.position.y = 10;
  tissue.rotation.z = 0.25;
  g.add(tissue);
  g.position.set(x, CLINIC.tableHeight, z);
  g.rotation.y = -0.35;
  return g;
}

function blocks(x, z) {
  const g = new THREE.Group();
  [['#d63c2f', 0, 0, 0], ['#2f6fd6', 5.2, 0, 1.2], ['#f2c12e', 2.4, 4.2, 0.4], ['#3aa35b', -5, 0, -1.5]].forEach(([c, dx, dy, dz], i) => {
    const b = box(4.2, 4.2, 4.2, mat({ color: c, roughness: 0.5 }), dx, 2.1 + dy, dz);
    b.rotation.y = i * 0.4;
    g.add(b);
  });
  g.position.set(x, CLINIC.tableHeight, z);
  return g;
}

function pencil(x, z, rot) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 15, 6), mat({ color: '#f2b632', roughness: 0.6 }));
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.4, 1.6, 6), mat({ color: '#e9cfa6' }));
  tip.position.y = 8.3;
  g.add(body, tip);
  g.rotation.z = Math.PI / 2;
  const holder = new THREE.Group();
  holder.add(g);
  holder.position.set(x, CLINIC.tableHeight + 0.45, z);
  holder.rotation.y = rot;
  return holder;
}

function stopwatch(x, z) {
  const g = new THREE.Group();
  const face = canvas(256, 256, (ctx, w) => {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(w / 2, w / 2, w / 2 - 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1f2a33';
    ctx.lineWidth = 6;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(w / 2 + Math.sin(a) * 100, w / 2 - Math.cos(a) * 100);
      ctx.lineTo(w / 2 + Math.sin(a) * 116, w / 2 - Math.cos(a) * 116);
      ctx.stroke();
    }
    ctx.strokeStyle = '#cf4b3a';
    ctx.beginPath();
    ctx.moveTo(w / 2, w / 2);
    ctx.lineTo(w / 2 + 70, w / 2 - 50);
    ctx.stroke();
  });
  const rim = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 1.6, 32), mat({ color: '#2b3a46', roughness: 0.35, metalness: 0.4 }));
  rim.position.y = 0.8;
  const dial = new THREE.Mesh(new THREE.CircleGeometry(3.4, 32), mat({ map: face, roughness: 0.3 }));
  dial.rotation.x = -Math.PI / 2;
  dial.position.y = 1.62;
  const knob = box(1.2, 1.2, 1.6, mat({ color: '#2b3a46' }), 0, 0.8, -4.6);
  g.add(rim, dial, knob);
  g.position.set(x, CLINIC.tableHeight, z);
  return g;
}

function tablet(x, z, rot) {
  const g = new THREE.Group();
  g.add(box(25, 0.8, 18, mat({ color: '#1d2228', roughness: 0.3, metalness: 0.3 }), 0, 0.4, 0));
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(23, 16), new THREE.MeshStandardMaterial({ map: tabletScreen(), emissive: '#ffffff', emissiveMap: null, emissiveIntensity: 0.0, roughness: 0.25 }));
  screen.material.emissiveMap = screen.material.map;
  screen.material.emissiveIntensity = 0.55;
  screen.rotation.x = -Math.PI / 2;
  screen.position.y = 0.82;
  g.add(screen);
  g.position.set(x, CLINIC.tableHeight, z);
  g.rotation.y = rot;
  return g;
}

function clipboard(x, z, rot) {
  const g = new THREE.Group();
  g.add(box(24, 0.5, 33, mat({ color: '#8a5a32', roughness: 0.6 }), 0, 0.25, 0));
  const sheet = card(21.5, 28, assessmentForm(), { thickness: 0.05, y: 0.5, z: 1.5 });
  g.add(sheet);
  g.add(box(8, 1.4, 2.5, mat({ color: '#b9c0c6', metalness: 0.8, roughness: 0.3 }), 0, 0.9, -15.4));
  g.add(pencil(13.5, 4, -1.4 - rot).translateY(-CLINIC.tableHeight + 0.5));
  g.position.set(x, CLINIC.tableHeight, z);
  g.rotation.y = rot;
  return g;
}

function plant(x, z) {
  const g = new THREE.Group();
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(14, 11, 26, 24), mat({ color: '#d9d2c3', roughness: 0.7 }));
  pot.position.y = 13;
  g.add(pot);
  const leaf = mat({ color: '#4f7f4c', roughness: 0.7, side: THREE.DoubleSide });
  for (let i = 0; i < 26; i++) {
    const l = new THREE.Mesh(new THREE.SphereGeometry(7, 8, 6), leaf);
    l.scale.set(0.45, 1.8, 0.12);
    const a = (i / 26) * Math.PI * 2;
    l.position.set(Math.cos(a) * 5, 38 + (i % 5) * 6, Math.sin(a) * 5);
    l.rotation.set(Math.sin(a) * 0.6, a, Math.cos(a) * 0.6);
    g.add(l);
  }
  g.position.set(x, 0, z);
  return g;
}

function shelf(x, z) {
  const g = new THREE.Group();
  const wood = mat({ map: woodTexture(), roughness: 0.6 });
  g.add(box(70, 2, 26, wood, 0, 0, 0));
  g.add(box(70, 2, 26, wood, 0, 34, 0));
  const colors = [['NAMING', '#2f6f8f'], ['COMPREHENSION', '#7a4f9a'], ['REPETITION', '#3f9d58'], ['READING', '#c4683a'], ['WRITING', '#8a6d3b']];
  colors.forEach(([label, color], i) => {
    const b = box(7, 30, 23, mat({ color, roughness: 0.55 }), -28 + i * 8, 16, 0);
    const spine = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 28), mat({ map: shelfLabel(label, color), roughness: 0.5 }));
    spine.position.set(-28 + i * 8, 16, 11.6);
    g.add(b, spine);
  });
  // a box of therapy materials and a stack of cards
  g.add(box(22, 14, 20, mat({ color: '#e3b04b', roughness: 0.65 }), 20, 8, 0));
  g.add(box(14, 4, 10, mat({ color: '#ffffff', roughness: 0.6 }), 22, 37, 2));
  g.position.set(x, 120, z);
  return g;
}

function wallClock(x, y, z) {
  const g = new THREE.Group();
  const face = canvas(512, 512, (ctx, w) => {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(w / 2, w / 2, w / 2 - 6, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 1; i <= 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      text(ctx, String(i), w / 2 + Math.sin(a) * 190, w / 2 - Math.cos(a) * 190, 54, '#1f2a33', 700);
    }
  });
  const rim = new THREE.Mesh(new THREE.CylinderGeometry(15, 15, 3, 48), mat({ color: '#2b3a46', roughness: 0.4 }));
  rim.rotation.x = Math.PI / 2;
  const dial = new THREE.Mesh(new THREE.CircleGeometry(13.6, 48), mat({ map: face, roughness: 0.4 }));
  dial.position.z = 1.55;
  const handMat = mat({ color: '#1f2a33' });
  const hour = box(1.1, 7.5, 0.4, handMat);
  const minute = box(0.8, 11, 0.4, handMat);
  hour.geometry.translate(0, 3.2, 0);
  minute.geometry.translate(0, 4.8, 0);
  hour.position.z = minute.position.z = 1.9;
  g.add(rim, dial, hour, minute);
  g.position.set(x, y, z + 1.5);
  g.userData.update = () => {
    const d = new Date();
    const m = d.getMinutes() + d.getSeconds() / 60;
    minute.rotation.z = -(m / 60) * Math.PI * 2;
    hour.rotation.z = -(((d.getHours() % 12) + m / 60) / 12) * Math.PI * 2;
  };
  g.userData.update();
  return g;
}

function windowWithBlinds(x, y, z) {
  const g = new THREE.Group();
  const frame = mat({ color: '#f4f4f2', roughness: 0.5 });
  const light = new THREE.Mesh(new THREE.PlaneGeometry(90, 110), new THREE.MeshBasicMaterial({ color: '#eaf3fb' }));
  g.add(light);
  const slat = mat({ color: '#f7f5ef', roughness: 0.6 });
  for (let i = 0; i < 16; i++) {
    const s = box(92, 0.6, 3.2, slat, 0, -50 + i * 6.8, 2);
    s.rotation.x = -0.9;
    g.add(s);
  }
  g.add(box(98, 4, 6, frame, 0, 57, 1), box(98, 4, 8, frame, 0, -57, 3), box(4, 118, 6, frame, -47, 0, 1), box(4, 118, 6, frame, 47, 0, 1));
  g.position.set(x, y, z + 0.5);
  return g;
}

// ---- the room ------------------------------------------------------------------------

export function buildClinic() {
  const room = new THREE.Group();
  room.name = 'clinic';
  const { wallZ } = CLINIC;

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), mat({ map: floorTexture(), roughness: 0.55 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = 150;
  floor.receiveShadow = true;
  room.add(floor);

  const wallMat = mat({ map: wallTexture(), roughness: 0.95 });
  const back = new THREE.Mesh(new THREE.PlaneGeometry(900, 320), wallMat);
  back.position.set(0, 160, wallZ);
  back.receiveShadow = true;
  room.add(back);
  for (const side of [-1, 1]) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(700, 320), wallMat);
    w.rotation.y = -side * Math.PI / 2;
    w.position.set(side * 260, 160, wallZ + 350);
    room.add(w);
  }
  // sage band at chair-rail height and a skirting board
  const band = mat({ color: '#b9c8b5', roughness: 0.9 });
  room.add(box(900, 90, 0.6, band, 0, 45, wallZ + 0.3));
  room.add(box(900, 4, 2, mat({ color: '#f1efe9', roughness: 0.6 }), 0, 91, wallZ + 1));
  room.add(box(900, 10, 1.6, mat({ color: '#8f8a80', roughness: 0.6 }), 0, 5, wallZ + 0.8));

  // visual aids on the wall
  room.add(card(44, 55, communicationBoard(), { wall: true, x: -58, y: 150, z: wallZ, thickness: 0.6 }));
  room.add(card(56, 35, feelingsScale(), { wall: true, x: 60, y: 160, z: wallZ, thickness: 0.6 }));
  room.add(card(48, 34, orientationBoard(), { wall: true, x: 128, y: 128, z: wallZ, thickness: 1.2 }));
  room.add(wallClock(12, 205, wallZ));
  room.add(windowWithBlinds(-180, 150, wallZ));
  room.add(shelf(-118, wallZ + 14));
  room.add(plant(180, wallZ + 30));

  room.add(chair());
  room.add(table());

  // assessment and therapy materials on the table
  const T = CLINIC.tableHeight;
  for (let n = 1; n <= 10; n++) room.add(card(5.6, 7.7, numberCard(n), { x: -29 + (n - 1) * 6.45, y: T, z: 51 }));
  [['🍎', 'apple', -22, 62, 0.08], ['🔑', 'key', 0, 63, -0.05], ['☕', 'cup', 22, 62, 0.1]].forEach(([e, w, x, z, r]) => room.add(card(11, 13.8, pictureCard(e, w), { x, y: T, z, rot: r })));
  room.add(card(20, 9.4, yesNoCard(), { x: 39, y: T, z: 44, rot: -0.12 }));
  room.add(card(26, 17.3, alphabetBoard(), { x: -42, y: T, z: 58, rot: 0.18 }));
  room.add(clipboard(44, 76, -0.3));
  room.add(tablet(-44, 78, 0.25));
  room.add(stopwatch(16, 81));
  room.add(blocks(-10, 80));
  room.add(mug(56, 36));
  room.add(tissueBox(-55, 34));

  room.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = o !== floor && o !== back;
      o.receiveShadow = true;
    }
  });
  room.userData.tick = () => room.traverse((o) => o.userData.update?.());
  return room;
}
