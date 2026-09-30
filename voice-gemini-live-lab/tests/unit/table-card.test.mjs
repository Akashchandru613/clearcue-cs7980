// The naming task's picture card on her table (public/js/table-card.js): the perspective map onto the card's
// face, the affine pieces it is drawn with, and finding the face in a photo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quadMap, triangleTransform, cardFace, faceSamples, facePresence } from '../../public/js/table-card.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('the map takes the unit square onto the card face: corners onto corners, and the middle where the diagonals cross', () => {
  const quad = [[553, 777], [676, 818], [648, 986], [527, 932]];
  const m = quadMap(quad);
  for (const [[u, v], [x, y]] of [[[0, 0], quad[0]], [[1, 0], quad[1]], [[1, 1], quad[2]], [[0, 1], quad[3]]]) {
    const [mx, my] = m(u, v);
    close(mx, x, 1e-6);
    close(my, y, 1e-6);
  }
  // the centre of a perspective quad is where its diagonals meet (not the average of the corners)
  const [p0, p1, p2, p3] = quad;
  const cross = (a, b, c, d) => {
    const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / ((b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]));
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  };
  const [cx, cy] = cross(p0, p2, p1, p3);
  const [mx, my] = m(0.5, 0.5);
  close(mx, cx, 1e-6);
  close(my, cy, 1e-6);
  // a parallelogram is the affine case
  const par = quadMap([[0, 0], [2, 0], [3, 1], [1, 1]]);
  assert.deepEqual(par(0.5, 0.5), [1.5, 0.5]);
});

test('each triangle is drawn with the affine transform that puts its corners on the target corners', () => {
  const s = [[0, 0], [60, 0], [60, 44]];
  const t = [[553, 777], [568, 782], [565, 803]];
  const [a, b, c, d, e, f] = triangleTransform(s, t);
  for (let i = 0; i < 3; i++) {
    const [x, y] = s[i];
    close(a * x + c * y + e, t[i][0], 1e-9);
    close(b * x + d * y + f, t[i][1], 1e-9);
  }
  assert.equal(triangleTransform([[0, 0], [1, 1], [2, 2]], t), null, 'a flat triangle has no transform');
});

/** A test picture: dark table, a white tilted card (the quad), a little noise. */
function scene(W, H, quad) {
  const data = new Uint8ClampedArray(W * H * 4);
  const inside = (x, y) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const [ax, ay] = quad[i], [bx, by] = quad[(i + 1) % 4];
      const z = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      if (z !== 0) {
        if (sign && Math.sign(z) !== sign) return false;
        sign = Math.sign(z);
      }
    }
    return true;
  };
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) % 3) - 1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    // the card's face shades a little from top to bottom, as in the photo
    const v = inside(x + 0.5, y + 0.5) ? 236 - (y - quad[0][1]) * 0.08 + noise() : 110 + noise() * 6;
    data[i] = data[i + 1] = data[i + 2] = v;
    data[i + 3] = 255;
  }
  return { data, width: W, height: H };
}

test('the card face is found in a picture: its four corners, in 0-1 picture coordinates', () => {
  const W = 400, H = 300;
  const quad = [[160, 90], [250, 110], [240, 230], [150, 210]];
  const img = scene(W, H, quad);
  const box = { xmin: 350, xmax: 670, ymin: 260, ymax: 800 }; // around the card, with table on all sides
  const face = cardFace(img, box);
  assert.ok(face, 'a face');
  face.forEach(([x, y], i) => {
    assert.ok(Math.abs(x * W - quad[i][0]) <= 2.5, `corner ${i} x: ${x * W} vs ${quad[i][0]}`);
    assert.ok(Math.abs(y * H - quad[i][1]) <= 2.5, `corner ${i} y: ${y * H} vs ${quad[i][1]}`);
  });
});

test('no card face: a dark box, or a box that is white all over', () => {
  const W = 200, H = 150;
  const dark = scene(W, H, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  assert.equal(cardFace(dark, { xmin: 200, xmax: 800, ymin: 200, ymax: 800 }), null);
  const white = scene(W, H, [[-10, -10], [210, -10], [210, 160], [-10, 160]]);
  assert.equal(cardFace(white, { xmin: 200, xmax: 800, ymin: 200, ymax: 800 }), null);
});

test('the default photo ships its picture card: not for Gemini to handle, with the face inside its box', () => {
  const scene = JSON.parse(readFileSync(new URL('../../assets/maria-reference/vidu-table-card.scene.json', import.meta.url), 'utf8'));
  const cards = scene.objects.filter((o) => o.role === 'card');
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.pickable, false);
  assert.equal(card.face.length, 4);
  for (const [x, y] of card.face) {
    assert.ok(x * 1000 >= card.box.xmin - 5 && x * 1000 <= card.box.xmax + 5, `x ${x}`);
    assert.ok(y * 1000 >= card.box.ymin - 5 && y * 1000 <= card.box.ymax + 5, `y ${y}`);
  }
  // the objects Gemini can handle do not include it
  assert.ok(scene.objects.filter((o) => o.pickable !== false).every((o) => o.role !== 'card'));
  // her head is marked (the page watches it to see her lean in to the card), above the card
  assert.equal(scene.head.length, 4);
  assert.ok(Math.max(...scene.head.map(([, y]) => y)) < Math.min(...card.face.map(([, y]) => y)));
});

test('the card on its spot, in her hand, or partly covered: told from the video by its face', () => {
  const W = 400, H = 300;
  const quad = [[160, 90], [250, 110], [240, 230], [150, 210]];
  const face = quad.map(([x, y]) => [x / W, y / H]);
  const ref = faceSamples(scene(W, H, quad), face);
  assert.equal(ref.length, 14 * 9);
  assert.ok(ref.every((v) => v > 215), 'the samples are all on the white card');
  // the same frame, and a slightly brighter one (exposure drift): there
  assert.ok(facePresence(ref, faceSamples(scene(W, H, quad), face)) > 0.95);
  const brighter = scene(W, H, quad);
  for (let i = 0; i < brighter.data.length; i += 4) for (let c = 0; c < 3; c++) brighter.data[i + c] += 6;
  assert.ok(facePresence(ref, faceSamples(brighter, face)) > 0.95);
  // the card lifted off: what was behind it shows (her shirt ~170, the wall ~204)
  const fill = (v) => {
    const img = scene(W, H, quad);
    for (let i = 0; i < img.data.length; i += 4) img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    return img;
  };
  assert.ok(facePresence(ref, faceSamples(fill(170), face)) < 0.05);
  assert.ok(facePresence(ref, faceSamples(fill(204), face)) < 0.2, 'the light wall is not the card');
  // her hand over a third of it: still mostly there
  const hand = scene(W, H, quad);
  for (let y = 0; y < H; y++) for (let x = 210; x < W; x++) {
    const i = (y * W + x) * 4;
    hand.data[i] = 190; hand.data[i + 1] = 150; hand.data[i + 2] = 130;
  }
  const p = facePresence(ref, faceSamples(hand, face));
  assert.ok(p > 0.5 && p < 0.85, `partly covered: ${p}`);
  assert.equal(facePresence(null, ref), null);
});

test('leaning in to look at the card shows in her head region; sitting back up matches again', () => {
  // a head: a dark oval on a light wall, then the same oval lower down (leaning forward and looking down)
  const W = 320, H = 180;
  const head = [[0.38, 0.06], [0.62, 0.06], [0.62, 0.55], [0.38, 0.55]];
  const frame = (dy) => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const inHead = ((x - 160) / 30) ** 2 + ((y - 50 - dy) / 38) ** 2 <= 1;
      const v = inHead ? 120 + ((x * 7 + y * 3) % 40) : 204;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
    return { data, width: W, height: H };
  };
  const ref = faceSamples(frame(0), head, 12, 12, 0.08);
  assert.ok(facePresence(ref, faceSamples(frame(0), head, 12, 12, 0.08)) > 0.95, 'sitting as she was');
  assert.ok(facePresence(ref, faceSamples(frame(1), head, 12, 12, 0.08)) > 0.75, 'a small sway is not a lean');
  assert.ok(facePresence(ref, faceSamples(frame(22), head, 12, 12, 0.08)) < 0.6, 'leaning in');
});
