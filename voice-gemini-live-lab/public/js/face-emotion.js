// An estimate of the student's facial expression of emotion, from their camera, entirely in the page (the same
// MediaPipe Face Landmarker blendshapes as face-coach.js; nothing is sent anywhere).
//
// What it is: each video frame's facial movements (brows, eyes, mouth, jaw: MediaPipe blendshapes plus distances
// between face landmarks), measured against the student's own resting face, are scored against seven expressions:
// neutral and the six basic expressions (happy, sad, angry, afraid, surprised, disgusted), with weights fitted on
// labelled video of actors. The scores are smoothed over about half a second, and the shown expression changes
// only when a new one holds for a moment.
//
// What it is not: a reading of what the student feels. A face can smile while nervous, and talking moves the
// mouth too. Treat it as "the face looked …", next to the recording, not as a verdict on the student.
// Accuracy on labelled video of actors it was not fitted on: 49% of clips over seven expressions (chance 14%);
// happy 91%, disgusted 84%, neutral 67%, angry 34%, surprised 31%, sad 13%, afraid 13% (scripts/emotion-bench.mjs).

/** The expressions, in a fixed order (the colours follow this order; neutral is grey). */
export const EMOTIONS = {
  neutral: { label: 'Neutral', color: ['#8a8f94', '#7d858c'] },
  happy: { label: 'Happy', color: ['#2a78d6', '#3987e5'] },
  sad: { label: 'Sad', color: ['#eb6834', '#d95926'] },
  angry: { label: 'Angry', color: ['#1baf7a', '#199e70'] },
  fearful: { label: 'Afraid', color: ['#eda100', '#c98500'] },
  surprised: { label: 'Surprised', color: ['#e87ba4', '#d55181'] },
  disgusted: { label: 'Disgusted', color: ['#008300', '#0ca30c'] },
};
export const EMOTION_KEYS = Object.keys(EMOTIONS);

/** Facial movements used, each the mean of its left and right blendshape where MediaPipe has both sides.
 * Eye gaze, head turn and sideways jaw/mouth shifts are left out: they say where the student looks, not how.
 * MediaPipe's blendshape model reports cheekSquint, noseSneer and cheekPuff as 0 on every frame, and brow raise
 * and eye widening only rarely (measured on 4,143 frames of actors' faces), so those movements are also measured
 * from the landmarks themselves (GEOMETRY). */
export const BLENDSHAPES = [
  'browDown', 'browInnerUp', 'browOuterUp', 'eyeSquint', 'eyeWide', 'eyeBlink',
  'mouthUpperUp', 'mouthSmile', 'mouthDimple', 'mouthFrown', 'mouthLowerDown', 'mouthShrugLower', 'mouthShrugUpper',
  'mouthStretch', 'mouthPress', 'mouthRollLower', 'mouthRollUpper', 'mouthPucker', 'mouthFunnel', 'mouthClose', 'jawOpen',
];

/** Distances between face landmarks, in a frame aligned with the eyes (so a tilted head does not change them) and
 * divided by the distance between the outer eye corners (so the distance to the camera does not either). */
export const GEOMETRY = ['browInnerHeight', 'browOuterHeight', 'browGap', 'eyeOpen', 'mouthOpen', 'mouthWidth', 'cornerLift', 'cornerHeight', 'upperLip', 'jaw'];
export const FEATURES = [...BLENDSHAPES, ...GEOMETRY];

/** The GEOMETRY values from MediaPipe's 478 face landmarks ({ x, y } normalised to the image; aspect = width/height). */
export function geometry(lm, aspect = 1) {
  if (!lm || lm.length < 400) return null;
  const pt = (i) => [lm[i].x * aspect, lm[i].y];
  const a = pt(33); // the student's right eye, outer corner
  const b = pt(263); // left eye, outer corner
  const iod = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const ux = (b[0] - a[0]) / iod;
  const uy = (b[1] - a[1]) / iod;
  const ox = (a[0] + b[0]) / 2;
  const oy = (a[1] + b[1]) / 2;
  // x along the eyes, y down the face, origin between the eyes, in eye-distance units
  const P = (i) => {
    const [px, py] = pt(i);
    const rx = px - ox;
    const ry = py - oy;
    return [(rx * ux + ry * uy) / iod, (-rx * uy + ry * ux) / iod];
  };
  const y = (i) => P(i)[1];
  const d = (i, j) => Math.hypot(P(i)[0] - P(j)[0], P(i)[1] - P(j)[1]);
  const mouthMid = (y(13) + y(14)) / 2;
  return [
    -(y(107) + y(336)) / 2, // inner brow ends above the eye line (AU1 raises, AU4 lowers)
    -(y(70) + y(300)) / 2, // outer brow ends (AU2)
    d(107, 336), // the inner brow ends apart (AU4 draws them together)
    (y(145) - y(159) + y(374) - y(386)) / 2, // eyelids apart (AU5 widens, AU7 and AU6 narrow)
    y(14) - y(13), // lips apart (AU25/26)
    d(61, 291), // mouth corners apart (AU12, AU20 widen)
    mouthMid - (y(61) + y(291)) / 2, // corners above the middle of the mouth (AU12 up, AU15 down)
    y(2) - (y(61) + y(291)) / 2, // corners below the nose (AU12 raises them, AU15 lowers)
    y(0) - y(2), // upper lip below the nose (AU10 shortens it)
    y(152) - y(2), // chin below the nose (the jaw)
  ];
}

/** One frame's blendshape scores ({ name: 0..1 }, with the landmark geometry as scores._geo) as the feature vector. */
export function features(scores) {
  const blend = BLENDSHAPES.map((f) => (f + 'Left' in scores ? ((scores[f + 'Left'] ?? 0) + (scores[f + 'Right'] ?? 0)) / 2 : (scores[f] ?? 0)));
  return [...blend, ...(scores._geo ?? GEOMETRY.map(() => 0))];
}

/**
 * The model: one linear score per expression over the movements above the student's resting face (neutral's score
 * is the fixed reference), turned into probabilities. The movements follow the Facial Action Coding System's
 * action units: AU1/AU2 brow raise (browInnerUp, browOuterUp, browInnerHeight, browOuterHeight), AU4 brow lowerer
 * (browDown, browGap), AU5/AU7 lids (eyeWide, eyeSquint, eyeOpen), AU10 upper lip raiser (mouthUpperUp, upperLip),
 * AU12 lip corner puller (mouthSmile, cornerLift, cornerHeight, mouthWidth), AU15 corner depressor (mouthFrown),
 * AU20 lip stretcher (mouthStretch), AU23/24 lip press (mouthPress), AU25/26 lips apart, jaw drop (mouthOpen, jawOpen).
 *
 * Weights fitted (multinomial logistic regression, L2 0.1, every expression weighted the same; scripts/emotion-bench.mjs
 * eval --fit) on the RAVDESS video of actors 1-4 speaking with each emotion: Livingstone & Russo (2018), PLoS ONE
 * 13(5): e0196391, CC BY-NC-SA 4.0, so these weights are for non-commercial research use and shared alike.
 * Hand-set FACS prototype weights reached 29% on the same clips (chance 14%); fitted, tested on an actor left out of
 * the fit: 49% (see the README). neutralBias 0.5 shows an expression only when it is clearer: neutral faces read as
 * neutral 67% of the time instead of 33%.
 */
export const DEFAULT_MODEL = {
  name: 'linear, fitted on RAVDESS actors 1-4',
  neutralBias: 0.5,
  weights: {
    happy: { bias: -1.81, browDown: -0.661, browInnerUp: -0.766, browOuterUp: -0.827, eyeSquint: 0.781, eyeWide: 0.484, eyeBlink: -0.387, mouthUpperUp: 0.728, mouthSmile: 1.28, mouthDimple: 3.03, mouthFrown: 0.82, mouthLowerDown: -0.393, mouthShrugLower: 2.4, mouthShrugUpper: -1.7, mouthStretch: 2.64, mouthRollLower: 1.2, mouthRollUpper: 0.676, mouthPucker: 0.226, mouthFunnel: -0.227, mouthClose: 7.24, browInnerHeight: 1.76, browOuterHeight: 1.41, browGap: 5.59, eyeOpen: 0.31, mouthWidth: 6.11, cornerLift: 8.91, cornerHeight: 6.38, upperLip: -7.84, jaw: 1.34 },
    sad: { bias: 0.257, browDown: 1.33, browInnerUp: 0.856, browOuterUp: -1.01, eyeSquint: 0.61, eyeWide: -2.77, eyeBlink: 0.632, mouthUpperUp: -0.877, mouthSmile: -0.513, mouthDimple: -5.13, mouthFrown: -1.47, mouthLowerDown: -0.493, mouthShrugLower: 0.597, mouthShrugUpper: -2.96, mouthStretch: -2.03, mouthPress: -0.313, mouthRollLower: 4.48, mouthRollUpper: -2.81, mouthPucker: -0.0452, mouthFunnel: -2.36, mouthClose: 4.06, jawOpen: 0.778, browInnerHeight: 2.69, browOuterHeight: -8.67, browGap: -25.6, eyeOpen: -3.69, mouthOpen: -0.871, mouthWidth: -1.59, cornerLift: -2.65, cornerHeight: -1.68, upperLip: 7.03, jaw: -4.21 },
    angry: { bias: -0.089, browDown: 0.171, browInnerUp: -0.869, browOuterUp: 0.144, eyeSquint: 0.453, eyeWide: -0.423, eyeBlink: -0.59, mouthUpperUp: -0.147, mouthSmile: -0.351, mouthDimple: 4.24, mouthFrown: -1.78, mouthLowerDown: 2.33, mouthShrugLower: 2.46, mouthShrugUpper: 2, mouthStretch: 0.607, mouthRollLower: 1.14, mouthRollUpper: 6.53, mouthPucker: 0.413, mouthFunnel: 2.23, mouthClose: -4.35, jawOpen: 1.32, browInnerHeight: -10.2, browOuterHeight: -6.5, browGap: 8.68, eyeOpen: 2.17, mouthOpen: 1.87, mouthWidth: -3.46, cornerLift: -1.76, cornerHeight: -1.74, upperLip: 1.82, jaw: -1.33 },
    fearful: { bias: -0.027, browDown: -0.717, browInnerUp: -0.451, browOuterUp: -1.6, eyeSquint: -2.2, eyeWide: 4.58, eyeBlink: -1.94, mouthUpperUp: -0.052, mouthSmile: -0.457, mouthDimple: -4.04, mouthFrown: -0.631, mouthLowerDown: 2.07, mouthShrugLower: -3.66, mouthShrugUpper: -1.86, mouthStretch: 2.11, mouthPress: -0.883, mouthRollLower: -3.09, mouthRollUpper: 1.37, mouthPucker: -0.164, mouthFunnel: -0.685, mouthClose: 6.97, jawOpen: 0.496, browOuterHeight: -6.17, browGap: -9.36, eyeOpen: 10.9, mouthOpen: 1.73, mouthWidth: -1.17, cornerLift: 3.21, cornerHeight: -0.202, upperLip: 5.11, jaw: -2.75 },
    surprised: { bias: -0.163, browDown: 0.197, browOuterUp: 1.03, eyeSquint: -1.71, eyeWide: 3.71, eyeBlink: -1.59, mouthUpperUp: -0.639, mouthSmile: -0.103, mouthDimple: 3.98, mouthFrown: -1.7, mouthLowerDown: -1.72, mouthShrugLower: -1.87, mouthShrugUpper: 1.83, mouthStretch: -3.15, mouthPress: -1.96, mouthRollLower: -2.3, mouthRollUpper: 0.913, mouthPucker: -0.635, mouthFunnel: -1.58, mouthClose: 6.45, browInnerHeight: -2.56, browOuterHeight: 6.39, browGap: 13.4, eyeOpen: 8.69, mouthOpen: -0.188, mouthWidth: -2.18, cornerLift: -0.367, cornerHeight: 0.536, upperLip: -0.695, jaw: -0.136 },
    disgusted: { bias: -0.757, browDown: 1.92, browInnerUp: -0.113, browOuterUp: -0.625, eyeSquint: 1.88, eyeBlink: 0.595, mouthUpperUp: 0.58, mouthSmile: -0.409, mouthDimple: -1.18, mouthFrown: 9.21, mouthLowerDown: -0.124, mouthShrugLower: 0.501, mouthShrugUpper: 9.13, mouthStretch: 3.85, mouthPress: -2.97, mouthRollUpper: -1.82, mouthPucker: 0.915, mouthFunnel: 1.68, mouthClose: -0.738, jawOpen: 0.408, browInnerHeight: -9.13, browOuterHeight: -13.8, browGap: -19.8, eyeOpen: -7.44, mouthOpen: 1.75, mouthWidth: -2.63, cornerLift: -2.43, cornerHeight: 0.555, upperLip: -14.1, jaw: -1.98 },
  },
};

/** The model as arrays: W[e][f] and b[e], for e in EMOTION_KEYS (neutral is the reference, its score 0). */
export function compileModel(model) {
  const W = EMOTION_KEYS.map((e) => FEATURES.map((f) => model.weights[e]?.[f] ?? 0));
  // neutral's score: 0, plus the model's preference for neutral (a higher value shows an expression only when it is clearer)
  // (an expression the model has no weights for is never chosen)
  const b = EMOTION_KEYS.map((e) => (e === 'neutral' ? (model.neutralBias ?? 0) : model.weights[e] ? (model.weights[e].bias ?? 0) : -30));
  return { name: model.name, W, b };
}

/** Probabilities of the seven expressions for one feature vector, measured from the resting face. */
export function classify(compiled, delta) {
  const z = compiled.W.map((w, e) => w.reduce((s, x, f) => s + x * delta[f], compiled.b[e]));
  const m = Math.max(...z);
  const ex = z.map((v) => Math.exp(v - m));
  const sum = ex.reduce((a, v) => a + v, 0);
  return ex.map((v) => v / sum);
}

/** The q-quantile of each column of rows (rows: arrays of equal length). */
export function columnQuantile(rows, q) {
  return FEATURES.map((_, f) => {
    const col = rows.map((r) => r[f]).sort((a, b) => a - b);
    return col[Math.min(col.length - 1, Math.max(0, Math.round(q * (col.length - 1))))];
  });
}

/**
 * Runs the expression estimate over a stream of frames (blendshape scores or null when no face is seen, with
 * their time in seconds). The resting face is a low quantile of each movement over the recent frames: the
 * face most of the time, so a student who smiles at the start still gets a neutral resting face, and slow
 * changes (light, posture) are followed.
 */
export class EmotionEstimator {
  constructor({ model = DEFAULT_MODEL, baselineSeconds = 3, windowSeconds = 90, quantile = 0.3, smoothSeconds = 0.5, holdSeconds = 0.8, lostSeconds = 1, baseline = null } = {}) {
    Object.assign(this, { baselineSeconds, windowSeconds, quantile, smoothSeconds, holdSeconds, lostSeconds });
    this.model = compileModel(model);
    this.fixedBase = baseline; // a resting face given up front (tests, benchmarks); otherwise learned
    this.base = baseline;
    this.history = []; // [t, features]
    this.baseAt = -Infinity;
    this.smooth = null;
    this.current = null; // the shown expression, or null (calibrating, or no face)
    this.candidate = null;
    this.candidateSince = null;
    this.lastFace = null;
    this.lastT = null;
    this.seconds = Object.fromEntries(EMOTION_KEYS.map((e) => [e, 0]));
    this.segments = []; // { emotion, start, end, confidence }
  }

  /** One frame. Returns { emotion, confidence, probs, changed } once calibrated with a face in view, else null
   * (changed: the shown expression is new on this frame; emotion null means the face was lost). */
  push(scores, t) {
    const dt = this.lastT == null ? 0 : Math.min(0.5, Math.max(0, t - this.lastT));
    this.lastT = t;
    if (this.current) this.seconds[this.current] += dt;
    if (!scores) {
      if (this.current && this.lastFace != null && t - this.lastFace >= this.lostSeconds) {
        this.closeSegment(this.lastFace);
        this.current = null;
        this.smooth = null;
        this.candidate = null;
        return { emotion: null, confidence: 0, probs: null, changed: true };
      }
      return null;
    }
    this.lastFace = t;
    const x = features(scores);
    if (!this.fixedBase) {
      this.history.push([t, x]);
      while (this.history.length && t - this.history[0][0] > this.windowSeconds) this.history.shift();
      if (t - this.history[0][0] < this.baselineSeconds || this.history.length < 10) return null;
      if (t - this.baseAt >= 1 || !this.base) {
        this.base = columnQuantile(this.history.map((h) => h[1]), this.quantile);
        this.baseAt = t;
      }
    }
    const probs = classify(this.model, x.map((v, f) => v - this.base[f]));
    const a = this.smooth ? 1 - Math.exp(-Math.max(dt, 0.033) / this.smoothSeconds) : 1;
    this.smooth = this.smooth ? this.smooth.map((p, i) => p + a * (probs[i] - p)) : probs;
    const top = this.smooth.indexOf(Math.max(...this.smooth));
    const emotion = EMOTION_KEYS[top];
    let changed = false;
    if (!this.current) {
      this.current = emotion;
      this.segments.push({ emotion, start: t, end: t, confidence: this.smooth[top] });
      changed = true;
    } else if (emotion !== this.current) {
      if (this.candidate !== emotion) {
        this.candidate = emotion;
        this.candidateSince = t;
      } else if (t - this.candidateSince >= this.holdSeconds) {
        this.closeSegment(this.candidateSince);
        this.current = emotion;
        this.segments.push({ emotion, start: this.candidateSince, end: t, confidence: this.smooth[top] });
        this.candidate = null;
        changed = true;
      }
    } else {
      this.candidate = null;
    }
    const seg = this.segments[this.segments.length - 1];
    const ci = EMOTION_KEYS.indexOf(this.current);
    seg.end = t;
    seg.confidence = Math.max(seg.confidence, this.smooth[ci]);
    return { emotion: this.current, confidence: this.smooth[ci], probs: Object.fromEntries(EMOTION_KEYS.map((e, i) => [e, this.smooth[i]])), changed };
  }

  closeSegment(at) {
    const seg = this.segments[this.segments.length - 1];
    if (seg) seg.end = Math.max(seg.start, at);
  }

  /** Seconds and share of the face-visible time per expression, and the timeline. */
  summary() {
    const total = Object.values(this.seconds).reduce((a, v) => a + v, 0);
    const share = Object.fromEntries(EMOTION_KEYS.map((e) => [e, total ? this.seconds[e] / total : 0]));
    const main = total ? EMOTION_KEYS.reduce((a, e) => (this.seconds[e] > this.seconds[a] ? e : a), 'neutral') : null;
    return {
      seconds: Object.fromEntries(EMOTION_KEYS.map((e) => [e, Math.round(this.seconds[e] * 10) / 10])),
      share,
      main,
      trackedSeconds: Math.round(total * 10) / 10,
      segments: this.segments.map((s) => ({ emotion: s.emotion, start: s.start, end: s.end, confidence: Math.round(s.confidence * 100) / 100 })),
      model: this.model.name,
    };
  }
}
