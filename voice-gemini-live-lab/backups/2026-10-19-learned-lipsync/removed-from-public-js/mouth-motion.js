// Mouth motion learned from real speakers (mouth-model.js), mapped onto a face.
//
// 1. predictMouth: from the phoneme classes around time t (as the lip-sync
//    timeline aligned them), predict what MediaPipe would measure on a person's
//    face: lip gap, mouth width, jaw, pucker, lip press … (relative to rest).
// 2. MouthRetarget: find the mix of the avatar's own mouth shapes that produces
//    those measurements on its face (non-negative least squares over the shape
//    responses measured by scripts/avatar-calibrate.mjs, in mouth-retarget.js).
import { MOUTH_CLASSES, CLASS_OF, OFFSETS, OUTPUTS, WEIGHTS, SPREAD } from './mouth-model.js';
import { SHAPES, RETARGET } from './mouth-retarget.js';

export { CLASS_OF, MOUTH_CLASSES };
const NC = MOUTH_CLASSES.length;
const CLASS_INDEX = Object.fromEntries(MOUTH_CLASSES.map((c, i) => [c, i]));

/**
 * @param {(t: number) => Record<string, number>} classesAt soft phoneme classes at time t ({class: weight}, weights sum to 1)
 * @returns {Record<string, number>} predicted measurements (relative to rest, average speaker)
 */
export function predictMouth(classesAt, t) {
  const out = {};
  for (const k of OUTPUTS) out[k] = WEIGHTS[k][OFFSETS.length * NC] - SILENT[k]; // bias, relative to silence
  OFFSETS.forEach((d, j) => {
    for (const [cls, w] of Object.entries(classesAt(t + d))) {
      const i = CLASS_INDEX[cls];
      if (i == null || !w) continue;
      for (const k of OUTPUTS) out[k] += w * WEIGHTS[k][j * NC + i];
    }
  });
  return out;
}
// The prediction for sustained silence: the mouth at rest is the zero point
const SILENT = Object.fromEntries(OUTPUTS.map((k) => [k, WEIGHTS[k][OFFSETS.length * NC] + OFFSETS.reduce((a, _, j) => a + WEIGHTS[k][j * NC + CLASS_INDEX.SIL], 0)]));

// Measurements the avatar's shapes visibly move, and how much each counts. (MediaPipe's
// lip-press, funnel and stretch scores barely respond on these rendered faces.)
const FIT = { open: 3, width: 0.6, jawOpen: 1, pucker: 1.5 };

export class MouthRetarget {
  /** @param {string} character key of RETARGET (built-in patient); others use Maria's calibration */
  constructor(character, { basis = SPEECH_SHAPES, ridge = 0.1 } = {}) {
    const cal = RETARGET[character] ?? RETARGET.maria;
    this.features = Object.keys(FIT);
    this.shapes = basis.filter((b) => SHAPES.includes(b));
    this.n = this.shapes.length;
    const cols = this.shapes.map((b) => SHAPES.indexOf(b));
    // A[f][s], scaled so each feature's typical human movement has weight FIT[f]
    this.scale = this.features.map((f) => FIT[f] / SPREAD[f]);
    this.A = this.features.map((f, i) => cols.map((c) => cal.R[f][c] * this.scale[i]));
    // Gram matrix AᵀA plus a ridge, so a shape is only used when it clearly helps
    this.G = Array.from({ length: this.n }, (_, s) => Array.from({ length: this.n }, (_, r) => this.A.reduce((a, row) => a + row[s] * row[r], 0) + (s === r ? ridge : 0)));
    this.w = new Float64Array(this.n);
    this.max = this.shapes.map((b) => SHAPE_MAX[b] ?? 1);
  }

  /**
   * Avatar shape weights (0–1) that best reproduce measurements y (box-constrained
   * least squares by coordinate descent, warm-started). Several shapes open the
   * mouth, so it needs many sweeps; with five shapes that is still only a few
   * thousand multiplications per frame.
   */
  solve(y, sweeps = 120) {
    const b = this.features.map((f, i) => (y[f] ?? 0) * this.scale[i]);
    const c = Array.from({ length: this.n }, (_, s) => this.A.reduce((a, row, i) => a + row[s] * b[i], 0));
    const { G, w } = this;
    for (let sweep = 0; sweep < sweeps; sweep++) {
      for (let s = 0; s < this.n; s++) {
        let g = -c[s];
        for (let r = 0; r < this.n; r++) g += G[s][r] * w[r];
        w[s] = Math.min(this.max[s], Math.max(0, w[s] - g / G[s][s]));
      }
    }
    return w;
  }

  /** Shape weights → morph names ("*" → Left and Right). */
  morphs(w = this.w) {
    const out = {};
    this.shapes.forEach((shape, s) => {
      if (shape.endsWith('*')) out[`${shape.slice(0, -1)}Left`] = out[`${shape.slice(0, -1)}Right`] = w[s];
      else out[shape] = w[s];
    });
    return out;
  }
}

// One shape per articulatory job: open the jaw, part the lips, round (pucker),
// funnel (sh, ch, r) and pull the lower lip down. (People's mouths do not get
// wider than at rest while talking in the GRID videos, so no stretcher.) Lip
// closure (p b m) and lip-to-teeth contact (f v) come from the transcript.
export const SPEECH_SHAPES = ['AU_26_JawDrop', 'AU_25_LipsPart', 'AU_18_LipPuckerer', 'AU_22_LipFunneler', 'AU_16_LowerLipDepressor'];
// The funneler bares the teeth on the Rocketbox faces, so rounding comes mostly from the puckerer
const SHAPE_MAX = { AU_22_LipFunneler: 0.4 };
