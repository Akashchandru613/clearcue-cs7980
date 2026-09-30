// The student's movements (public/js/movement.js), on simulated frames: nods and head shakes are found and
// counted once, talking, reading notes and a glance aside are not mistaken for them, looking away and leaning are
// states measured against the student's own usual position, and hands are judged as a gesture, pointing or a
// touch of the face. The same detection on rendered video: scripts/movement-bench.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MovementTracker, Oscillation } from '../../public/js/movement.js';
import { headPose, straightness } from '../../public/js/movement-vision.js';

const FPS = 15;
const FACE_BOX = { x0: 0.55, y0: 0.15, x1: 0.8, y1: 0.5 };
let seed = 7;
const jitter = (a) => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 2 * a;

/** Run a tracker over `seconds` of frames from pose(t) → { pitch, yaw, distance, hands, face: false }. */
function run(seconds, pose, options) {
  seed = 7; // the same noise every run, so a case fails (or not) the same way each time
  const tr = new MovementTracker(options);
  const results = [];
  for (let i = 0; i <= seconds * FPS; i++) {
    const t = i / FPS;
    const p = { pitch: 0, yaw: 0, distance: 50, hands: [], ...pose(t) };
    const face = p.face === false ? null : { yaw: p.yaw + jitter(0.3), pitch: p.pitch + jitter(0.3), roll: 0, distance: p.distance * (1 + jitter(0.003)), box: FACE_BOX };
    const hands = p.hands.map((h) => ({ size: 0.15, box: { x0: h.x - 0.08, x1: h.x + 0.08, y0: h.y - 0.08, y1: h.y + 0.08 }, pointing: false, ...h, center: { x: h.x + jitter(0.003), y: h.y + jitter(0.003) } }));
    results.push({ t, r: tr.push({ t, face, hands }) });
  }
  return { tr, results, events: tr.summary().events, at: (t) => results.find((x) => x.t >= t)?.r };
}
const bump = (u) => (u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u));
const kinds = (events) => events.map((e) => e.kind);

test('the usual position is learned first: nothing is judged in the first 3 s, then the student is facing the patient', () => {
  const { results, at } = run(6, () => ({}));
  assert.ok(results.filter((x) => x.t < 2.9).every((x) => x.r === null));
  assert.equal(at(5).posture, 'facing');
  assert.equal(at(5).lean, 'usual');
  assert.deepEqual(at(5).label, { kind: 'facing', text: 'Facing the patient' });
});

test('a nod is found once, about a second after it ends (once the head has stayed still); three quick nods are one nod', () => {
  let r = run(10, (t) => ({ pitch: -8 * bump((t - 5) / 0.7) }));
  assert.deepEqual(kinds(r.events), ['nod']);
  assert.ok(r.events[0].t > 5.7 && r.events[0].t < 7.2, `at ${r.events[0].t}`);
  assert.ok(r.events[0].start >= 4.9 && r.events[0].end <= 5.9, `from ${r.events[0].start} to ${r.events[0].end}`);
  // three quick, smaller nods in a row, the middle one weaker
  r = run(10, (t) => {
    const u = (t - 5) / 1.65;
    const k = Math.floor(u * 3);
    return { pitch: (k === 1 ? -3.4 : -5) * bump((u * 3) % 1) * (u > 0 && u < 1 ? 1 : 0) };
  });
  assert.deepEqual(kinds(r.events), ['nod']);
});

test('talking (the head bobbing ±2°), reading notes (head down and held) and a slow look down and back are not nods', () => {
  const talk = run(14, (t) => ({ pitch: 1.6 * Math.sin(2 * Math.PI * 2.3 * t) + 0.8 * Math.sin(2 * Math.PI * 3.7 * t + 1), yaw: 1.8 * Math.sin(2 * Math.PI * 1.7 * t + 2) }));
  assert.deepEqual(talk.events, []);
  const notes = run(12, (t) => ({ pitch: t > 5 && t < 9 ? -25 : 0 }));
  assert.deepEqual(notes.events, []);
  const slow = run(12, (t) => ({ pitch: -10 * bump((t - 5) / 3) }));
  assert.deepEqual(slow.events, []);
});

test('talking that starts after stillness is not a nod; a clear nod while talking still is', () => {
  const talk = (t) => (t > 6 ? 1.6 * Math.sin(2 * Math.PI * 2.3 * t) + 0.8 * Math.sin(2 * Math.PI * 3.7 * t + 1) : 0);
  let r = run(16, (t) => ({ pitch: talk(t) }));
  assert.deepEqual(r.events, []);
  r = run(16, (t) => ({ pitch: talk(t) + (t > 10 && t < 10.7 ? -12 * bump((t - 10) / 0.7) : 0) }));
  assert.deepEqual(kinds(r.events), ['nod']);
});

test('looking down at notes and looking aside are states (with a short delay); a glance aside is not', () => {
  const r = run(16, (t) => ({ pitch: t > 4 && t < 8 ? -25 : 0, yaw: t > 10 && t < 13 ? 30 : 0 }));
  assert.equal(r.at(5.5).posture, 'down');
  assert.equal(r.at(4.3).posture, 'facing', 'not before it has lasted a moment');
  assert.equal(r.at(9).posture, 'facing');
  assert.equal(r.at(11.5).posture, 'away');
  assert.equal(r.at(14).posture, 'facing');
  assert.deepEqual(r.events, []);
  const glance = run(10, (t) => ({ yaw: t > 5 && t < 5.5 ? -25 : 0 }));
  assert.ok(glance.results.every((x) => !x.r || x.r.posture === 'facing'));
  assert.deepEqual(glance.events, []);
});

test('a head shake (side to side, twice) is found once; a glance out and back is not a shake', () => {
  const r = run(10, (t) => {
    const u = (t - 5) / 1.6;
    return { yaw: u > 0 && u < 1 ? 12 * Math.sin(2 * Math.PI * 2 * u) * Math.min(1, u * 6, (1 - u) * 6) : 0 };
  });
  assert.deepEqual(kinds(r.events), ['shake']);
  const out = run(10, (t) => ({ yaw: 20 * bump((t - 5) / 0.6) }));
  assert.deepEqual(out.events, []);
});

test('the usual position is the student’s own: a camera off to the side is still "facing"', () => {
  const r = run(10, () => ({ yaw: 24, pitch: -12 }));
  assert.equal(r.at(8).posture, 'facing');
});

test('leaning in and sitting back, from the face’s distance against the usual', () => {
  const r = run(20, (t) => ({ distance: t > 6 && t < 10 ? 41 : t > 13 && t < 17 ? 60 : 50 }));
  assert.equal(r.at(8).lean, 'in');
  assert.equal(r.at(12).lean, 'usual');
  assert.equal(r.at(15).lean, 'back');
  assert.equal(r.at(19.5).lean, 'usual');
  const s = r.tr.summary();
  assert.ok(s.seconds.in > 2.5 && s.seconds.in < 4.5, `in ${s.seconds.in}`);
  assert.ok(s.segments.some((x) => x.track === 'lean' && x.kind === 'in'));
});

test('hands: moving for a while is a gesture; pointing is pointing (not a gesture too); a hand on the face is a touch', () => {
  // a hand comes up and moves side to side for 2 s
  let r = run(12, (t) => (t > 5 && t < 7.5 ? { hands: [{ x: 0.4 + 0.12 * Math.sin(2 * Math.PI * 1.2 * t), y: 0.75 }] } : {}));
  assert.deepEqual(kinds(r.events), ['gesture']);
  // comes up (moving), then points, held still
  r = run(12, (t) => (t > 5 && t < 8 ? { hands: [{ x: 0.35, y: t < 5.5 ? 0.95 - (t - 5) : 0.45, pointing: t > 5.6 }] } : {}));
  assert.deepEqual(kinds(r.events), ['point']);
  // up to the chin and held there: a touch, not a gesture
  r = run(12, (t) => (t > 5 && t < 8.5 ? { hands: [{ x: 0.66, y: t < 5.5 ? 0.95 - (t - 5) * 0.9 : 0.47 }] } : {}));
  assert.deepEqual(kinds(r.events), ['touch']);
  assert.ok(r.events[0].end > 8 && r.events[0].end < 9.5, `ends ${r.events[0].end}`);
  // a hand resting still in view (only its landmarks jitter) is nothing
  r = run(12, (t) => (t > 5 && t < 10 ? { hands: [{ x: 0.3 + jitter(0.006), y: 0.8 + jitter(0.006) }] } : {}));
  assert.deepEqual(r.events, []);
});

test('pointing that flickers from frame to frame (as the finger shape does) still counts once', () => {
  let k = 0;
  const r = run(12, (t) => (t > 5 && t < 8 ? { hands: [{ x: 0.35, y: 0.45, pointing: t > 5.3 && k++ % 3 !== 0 }] } : {}));
  assert.deepEqual(kinds(r.events), ['point']);
});

test('a point whose finger reads as pointing in only 2 frames of 5, then the hand lowered, is a point, not a gesture', () => {
  // the movement bench's 3D patient with low hand-detection thresholds: the held point never reaches half of the
  // frames, and lowering the hand afterwards is real movement
  const hand = (t) => {
    if (t <= 5 || t >= 9) return {};
    const y = t < 5.5 ? 1.0 - (t - 5) : t < 8.4 ? 0.5 : 0.5 + (t - 8.4) * 0.9;
    return { hands: [{ x: 0.35, y, pointing: t >= 5.5 && t < 8.4 && Math.floor(t * 15) % 5 < 2 }] };
  };
  const r = run(13, hand);
  assert.deepEqual(kinds(r.events), ['point']);
});

test('the face out of view is "not in view" after a second; the live label shows a movement for 2 s; the summary adds up', () => {
  const r = run(16, (t) => ({ face: !(t > 6 && t < 9), pitch: -8 * bump((t - 11) / 0.7) }));
  assert.equal(r.at(6.5).posture, 'facing', 'a moment without a face is not yet "not in view"');
  assert.equal(r.at(8).posture, 'unseen');
  assert.equal(r.at(10).posture, 'facing');
  const nodAt = r.events.find((e) => e.kind === 'nod').t;
  assert.equal(r.at(nodAt + 1).label.kind, 'nod');
  assert.equal(r.at(nodAt + 2.5).label.kind, 'facing');
  const s = r.tr.summary();
  assert.ok(Math.abs(s.seconds.tracked - (s.seconds.facing + s.seconds.away + s.seconds.down + s.seconds.unseen)) < 0.01);
  assert.equal(s.counts.nod, 1);
  assert.ok(s.share.facing > 0.6 && s.share.facing < 0.9);
});

test('from a real webcam take: a dip that comes back only halfway, a 4° settling movement, and the head moving under a hand on the chin are not nods', () => {
  // down 5°, back up only halfway, then drifting back a second later
  let r = run(12, (t) => ({ pitch: t < 6 ? 0 : t < 6.15 ? -5.2 * ((t - 6) / 0.15) : t < 6.6 ? -5.2 + 2.6 * ((t - 6.15) / 0.45) : t < 7.8 ? -2.6 : t < 8.2 ? -2.6 + 2.6 * ((t - 7.8) / 0.4) : 0 }));
  assert.deepEqual(r.events, []);
  // a small 4.5° dip and back (below a real nod's 6-12°)
  r = run(12, (t) => ({ pitch: -4.5 * bump((t - 6) / 0.7) }));
  assert.deepEqual(r.events, []);
  // a hand on the chin while the head moves under it: a touch, no nod
  r = run(12, (t) => ({ pitch: t > 6 && t < 9 ? -9 * bump(((t - 6) % 0.8) / 0.8) : 0, hands: t > 5 && t < 9.5 ? [{ x: 0.66, y: 0.47 }] : [] }));
  assert.deepEqual(kinds(r.events), ['touch']);
});

test('a slow, steady look down and back (2 s each way) is not a nod, even with noise on it', () => {
  const r = run(14, (t) => ({ pitch: (t > 5 && t < 9 ? -6 * bump((t - 5) / 4) : 0) + jitter(0.4) }));
  assert.deepEqual(r.events.filter((e) => e.kind === 'nod'), []);
});

test('leaning in or back tilts the head against the camera while the student still looks at the screen: not "looking away"', () => {
  // from a real take: leaning in measured 14° down, sitting back up to 29° up
  const r = run(24, (t) => (t > 6 && t < 11 ? { distance: 35, pitch: -14 } : t > 14 && t < 19 ? { distance: 63, pitch: 29 } : {}));
  assert.equal(r.at(9).lean, 'in');
  assert.equal(r.at(9).posture, 'facing');
  assert.equal(r.at(17).lean, 'back');
  assert.equal(r.at(17).posture, 'facing');
  // but really looking down while leaning in still counts
  const d = run(14, (t) => (t > 6 ? { distance: 35, pitch: t > 9 ? -34 : -12 } : {}));
  assert.equal(d.at(11).posture, 'down');
});

test('hands as a real webcam sees them: found in a few frames while waving, big when close; pointing at the screen (finger hidden) is a gesture', () => {
  // a wave found in only some frames (blur), the hand big (close to the camera): still a gesture
  let r = run(14, (t) => (t > 5 && t < 8 && Math.floor(t * 15) % 3 !== 0 ? { hands: [{ x: 0.3 + 0.25 * Math.sin(2 * Math.PI * 1.1 * t), y: 0.7, size: 0.36 }] } : {}));
  assert.deepEqual(kinds(r.events), ['gesture']);
  // the hand comes up and holds still, pointing at the camera (its shape reads as a loose hand): a gesture once
  // the episode is over
  r = run(14, (t) => (t > 5 && t < 8 ? { hands: [{ x: 0.4, y: t < 5.6 ? 1.0 - (t - 5) * 0.8 : 0.52, size: 0.3, pointing: t > 6 && Math.floor(t * 15) % 9 === 0 }] } : {}));
  assert.deepEqual(kinds(r.events), ['gesture']);
  assert.ok(r.events[0].t > 8 && r.events[0].t < 9.6, `at ${r.events[0].t}`);
});

test('Oscillation: a swing has to be big enough, quick enough, and the run long enough', () => {
  const o = new Oscillation({ min: 5, swings: 2 });
  const feed = (fn, from, to) => {
    let out = null;
    for (let t = from; t <= to; t += 1 / FPS) out = o.push(fn(t), t) ?? out;
    return out;
  };
  assert.equal(feed((t) => 3 * bump((t - 1) / 0.6), 0, 3), null, 'too small');
  assert.equal(feed((t) => -10 * bump((t - 4) / 3), 3, 8), null, 'too slow');
  assert.ok(feed((t) => -9 * bump((t - 9) / 0.6), 8, 11), 'a nod');
});

test('head pose from the face transform: angles in degrees, distance from the translation', () => {
  // a pure turn of 30° about the vertical axis, 50 cm away
  const a = (30 * Math.PI) / 180;
  const m = [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, -50, 1];
  const p = headPose(m);
  assert.ok(Math.abs(Math.abs(p.yaw) - 30) < 1e-6);
  assert.ok(Math.abs(p.pitch) < 1e-6 && Math.abs(p.roll) < 1e-6);
  assert.ok(Math.abs(p.distance - 50) < 1e-9);
  assert.equal(headPose(null), null);
  // a straight finger and a curled one
  const pt = (x, y, z = 0) => ({ x, y, z });
  assert.ok(straightness([pt(0, 0), pt(0, 1), pt(0, 2), pt(0, 3)], [0, 1, 2, 3]) > 0.99);
  assert.ok(straightness([pt(0, 0), pt(0, 1), pt(0.8, 1.4), pt(0.6, 0.6)], [0, 1, 2, 3]) < 0.4);
});
