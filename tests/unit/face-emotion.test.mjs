// The facial-expression estimate (public/js/face-emotion.js): the landmark geometry ignores head tilt and distance,
// the shipped model reads each expression's typical movement correctly, movements are measured from the student's
// own resting face, a brief movement does not change the shown expression, and the timeline and totals add up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODEL, EMOTION_KEYS, EmotionEstimator, FEATURES, GEOMETRY, classify, compileModel, features, geometry } from '../../public/js/face-emotion.js';

const PAIRED = new Set(['browDown', 'browOuterUp', 'eyeSquint', 'eyeWide', 'eyeBlink', 'mouthUpperUp', 'mouthSmile', 'mouthDimple', 'mouthFrown', 'mouthLowerDown', 'mouthStretch', 'mouthPress']);
// a resting face as MediaPipe sees it (an actor's 30th-percentile frame in the RAVDESS clips), in FEATURES order
const REST = [0.54, 0, 0.001, 0.596, 0.003, 0.127, 0, 0.016, 0.005, 0, 0.003, 0.001, 0.006, 0.008, 0.026, 0.003, 0.011, 0.005, 0.005, 0.005, 0.024, 0.172, 0.13, 0.321, 0.066, 0.047, 0.604, 0.024, -0.256, 0.167, 0.773];
// the average movement above the resting face of each expression in the RAVDESS clips (the middle of each clip, 4 actors)
const TYPICAL = {
  happy: { eyeSquint: 0.15, eyeBlink: 0.126, mouthUpperUp: 0.311, mouthSmile: 0.705, mouthLowerDown: 0.085, jawOpen: 0.122, mouthOpen: 0.077, mouthWidth: 0.125, cornerLift: 0.064, cornerHeight: 0.07, upperLip: -0.01, jaw: 0.049 },
  sad: { browDown: 0.16, browInnerUp: 0.076, eyeSquint: 0.112, eyeBlink: 0.125, mouthSmile: 0.122, mouthPucker: 0.046, jawOpen: 0.094, browInnerHeight: 0.031, mouthOpen: 0.025, mouthWidth: 0.017, cornerLift: 0.012, cornerHeight: 0.012, upperLip: 0.019, jaw: 0.019 },
  angry: { browDown: 0.095, browOuterUp: 0.028, eyeSquint: 0.076, eyeWide: 0.012, eyeBlink: 0.04, mouthUpperUp: 0.064, mouthSmile: 0.109, mouthDimple: 0.012, mouthLowerDown: 0.056, mouthShrugUpper: 0.011, mouthStretch: 0.014, mouthPress: 0.018, mouthRollUpper: 0.028, mouthPucker: 0.097, mouthFunnel: 0.03, jawOpen: 0.182, eyeOpen: 0.017, mouthOpen: 0.074, cornerLift: 0.016, upperLip: 0.013, jaw: 0.039 },
  fearful: { browDown: 0.015, browInnerUp: 0.059, browOuterUp: 0.018, eyeSquint: -0.045, eyeWide: 0.051, eyeBlink: -0.013, mouthUpperUp: 0.048, mouthSmile: 0.126, mouthLowerDown: 0.047, mouthStretch: 0.015, mouthPress: 0.019, mouthRollUpper: 0.017, mouthPucker: 0.054, mouthFunnel: 0.018, jawOpen: 0.136, browInnerHeight: 0.025, eyeOpen: 0.035, mouthOpen: 0.054, mouthWidth: 0.014, cornerLift: 0.023, cornerHeight: 0.011, upperLip: 0.022, jaw: 0.026 },
  surprised: { browDown: 0.011, browInnerUp: 0.171, browOuterUp: 0.161, eyeSquint: -0.062, eyeWide: 0.051, eyeBlink: -0.011, mouthUpperUp: 0.015, mouthSmile: 0.125, mouthLowerDown: 0.014, mouthShrugUpper: 0.011, mouthPress: 0.012, mouthRollUpper: 0.016, mouthPucker: 0.05, mouthFunnel: 0.018, jawOpen: 0.128, browInnerHeight: 0.038, browOuterHeight: 0.024, browGap: 0.014, eyeOpen: 0.035, mouthOpen: 0.046, cornerLift: 0.018, cornerHeight: 0.011, upperLip: 0.019, jaw: 0.032 },
  disgusted: { browDown: 0.413, eyeSquint: 0.267, eyeBlink: 0.173, mouthUpperUp: 0.224, mouthSmile: 0.168, mouthFrown: 0.015, mouthLowerDown: 0.058, mouthShrugUpper: 0.031, mouthStretch: 0.038, mouthPucker: 0.06, mouthFunnel: 0.023, jawOpen: 0.085, browInnerHeight: -0.03, browOuterHeight: -0.016, browGap: -0.01, eyeOpen: -0.022, mouthOpen: 0.065, mouthWidth: 0.027, cornerLift: 0.016, cornerHeight: 0.033, upperLip: -0.021 },
};
/** A frame's scores (as FaceCoach hands them over) for the resting face plus some movements. */
const face = (moves = {}) => {
  const x = REST.map((v, i) => v + (moves[FEATURES[i]] ?? 0));
  const s = {};
  FEATURES.forEach((f, i) => {
    if (GEOMETRY.includes(f)) return;
    if (PAIRED.has(f)) s[f + 'Left'] = s[f + 'Right'] = x[i];
    else s[f] = x[i];
  });
  s._geo = x.slice(FEATURES.length - GEOMETRY.length);
  return s;
};
// for the timing tests, a simple model: a smile is happy, raised outer brows are surprised
const TEST_MODEL = { name: 'test', weights: { happy: { bias: -3, mouthSmile: 10 }, surprised: { bias: -3, browOuterUp: 10 }, sad: { bias: -3, mouthFrown: 10 } } };
const SMILE = { mouthSmile: 0.7 };
const SURPRISE = { browOuterUp: 0.7 };

/** Feed a face for `seconds` at 10 frames a second, from time t; returns the last result and the new time. */
const hold = (est, scores, seconds, t) => {
  let r = null;
  for (let i = 0; i < Math.round(seconds * 10); i++) {
    const x = est.push(scores, t);
    if (x) r = x;
    t += 0.1;
  }
  return { r, t };
};

test('features: left and right sides are averaged; the landmark geometry follows', () => {
  const x = features({ ...face(), mouthSmileLeft: 0.6, mouthSmileRight: 0.2 });
  assert.equal(x[FEATURES.indexOf('mouthSmile')].toFixed(2), '0.40');
  assert.equal(x.length, FEATURES.length);
  assert.equal(x[FEATURES.indexOf('jaw')], REST[FEATURES.indexOf('jaw')]);
});

test('landmark geometry does not change with head tilt, distance or the camera\'s aspect ratio', () => {
  // a face's landmarks (any points will do), then the same face tilted 20°, half as far away, on a 16:9 camera
  let seed = 3;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const pts = Array.from({ length: 478 }, () => [rnd() * 0.3 - 0.15, rnd() * 0.4 - 0.2]);
  pts[33] = [-0.1, 0];
  pts[263] = [0.1, 0];
  const place = (angle, scale, aspect) => pts.map(([x, y]) => {
    const c = Math.cos(angle), s = Math.sin(angle);
    return { x: (0.5 + scale * (x * c - y * s)) / aspect, y: 0.5 + scale * (x * s + y * c) };
  });
  const a = geometry(place(0, 1, 1), 1);
  const b = geometry(place((20 * Math.PI) / 180, 2, 16 / 9), 16 / 9);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${GEOMETRY[i]}: ${v} vs ${b[i]}`));
  assert.equal(geometry(null), null);
});

test('the shipped model reads the resting face as neutral and each expression\'s typical movement as that expression', () => {
  const m = compileModel(DEFAULT_MODEL);
  const base = features(face());
  const top = (moves) => {
    const p = classify(m, features(face(moves)).map((v, f) => v - base[f]));
    return EMOTION_KEYS[p.indexOf(Math.max(...p))];
  };
  assert.equal(top({}), 'neutral');
  for (const [emotion, moves] of Object.entries(TYPICAL)) assert.equal(top(moves), emotion, `${emotion}'s typical movement`);
});

test('waits for the resting face, then shows neutral; a held smile becomes happy', () => {
  const est = new EmotionEstimator({ model: TEST_MODEL });
  assert.equal(est.push(face(), 0), null, 'nothing before the resting face is learned');
  let { r, t } = hold(est, face(), 4, 0);
  assert.equal(r.emotion, 'neutral');
  ({ r, t } = hold(est, face(SMILE), 2, t));
  assert.equal(r.emotion, 'happy');
  assert.ok(r.confidence > 0.5);
});

test('a brief movement (under the hold time) does not change the shown expression', () => {
  const est = new EmotionEstimator({ model: TEST_MODEL, holdSeconds: 0.8 });
  let { t } = hold(est, face(), 4, 0);
  let r;
  ({ r, t } = hold(est, face(SURPRISE), 0.5, t));
  assert.equal(r.emotion, 'neutral');
  ({ r, t } = hold(est, face(), 1, t));
  assert.equal(r.emotion, 'neutral');
  assert.equal(est.summary().segments.length, 1);
});

test('a student whose resting face turns up at the corners is neutral, not happy (own resting face)', () => {
  const est = new EmotionEstimator({ model: TEST_MODEL });
  let { r, t } = hold(est, face({ mouthSmile: 0.35 }), 6, 0);
  assert.equal(r.emotion, 'neutral');
  ({ r, t } = hold(est, face({ mouthSmile: 0.95 }), 2, t));
  assert.equal(r.emotion, 'happy');
});

test('an expression held at the very start does not become the resting face (low quantile of the window)', () => {
  const est = new EmotionEstimator({ model: TEST_MODEL });
  let { t } = hold(est, face(SMILE), 3, 0);
  let r;
  ({ r, t } = hold(est, face(), 20, t));
  assert.equal(r.emotion, 'neutral');
  ({ r, t } = hold(est, face(SMILE), 2, t));
  assert.equal(r.emotion, 'happy');
});

test('the face leaving the camera closes the expression; the summary adds up', () => {
  const est = new EmotionEstimator({ model: TEST_MODEL });
  let { t } = hold(est, face(), 5, 0);
  let r;
  ({ t } = hold(est, face(SURPRISE), 3, t));
  ({ r, t } = hold(est, null, 1.5, t));
  assert.equal(r.emotion, null);
  assert.equal(r.changed, true);
  const s = est.summary();
  assert.deepEqual(s.segments.map((x) => x.emotion), ['neutral', 'surprised']);
  assert.ok(Math.abs(s.trackedSeconds - (s.seconds.neutral + s.seconds.surprised)) < 0.25);
  assert.ok(s.seconds.surprised > 1.5 && s.seconds.surprised < 3.5, `surprised ${s.seconds.surprised} s`);
  assert.ok(Math.abs(Object.values(s.share).reduce((a, v) => a + v, 0) - 1) < 1e-9);
  assert.equal(s.main, 'neutral');
});
