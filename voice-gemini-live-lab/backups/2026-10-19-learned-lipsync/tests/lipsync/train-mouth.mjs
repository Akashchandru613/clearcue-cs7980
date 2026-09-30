// Learns how real mouths move from the GRID videos: a ridge regression from the
// phonemes around each moment (aligned to the audio) to the mouth measurements
// MediaPipe reads off the speaker's face (lip gap, width, jaw, pucker, …).
//
//   node tests/lipsync/train-mouth.mjs [--holdout] [--out=public/js/mouth-model.js]
//
// --holdout: leave-one-speaker-out evaluation instead of writing the model.
// The phonemes at several offsets around t (−120 … +120 ms) are the inputs, so the
// model learns timing and coarticulation (lips rounding ahead of "oo", jaw
// staying open through "t", …) directly from people.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadGrid, MOUTH_FEATURES } from './grid.mjs';
import { restPoses } from './human-mouth.mjs';

// Phoneme classes the regression sees. Sounds GRID does not contain borrow a
// visually similar one (same lip and jaw gesture).
export const MOUTH_CLASSES = ['SIL', 'B', 'P', 'M', 'F', 'V', 'W', 'UW', 'OW', 'AO', 'R', 'L', 'IY', 'IH', 'EY', 'EH', 'AE', 'AA', 'AH', 'AY', 'AW', 'T', 'D', 'N', 'S', 'Z', 'TH', 'K', 'G', 'CH', 'JH', 'Y'];
export const CLASS_OF = { ...Object.fromEntries(MOUTH_CLASSES.map((c) => [c, c])), SH: 'CH', ZH: 'JH', NG: 'N', OY: 'OW', UH: 'UW', ER: 'R', HH: 'AH', DH: 'TH' };
export const OFFSETS = [-0.12, -0.08, -0.04, 0, 0.04, 0.08, 0.12];
// What the model predicts (MediaPipe ARKit scores and lip geometry, relative to rest)
export const OUTPUTS = ['open', 'width', 'jawOpen', 'mouthClose', 'pucker', 'funnel', 'press', 'rollLower', 'rollUpper', 'stretch', 'lowerDown', 'upperUp'];

const NIN = OFFSETS.length * MOUTH_CLASSES.length + 1;

/** Phoneme class at time t in a clip (SIL outside words). */
function classAt(phones, t) {
  for (const p of phones) if (t >= p.start && t < p.end) return CLASS_OF[p.ph] ?? 'AH';
  return 'SIL';
}
function inputRow(phones, t) {
  const x = new Float64Array(NIN);
  OFFSETS.forEach((d, k) => (x[k * MOUTH_CLASSES.length + MOUTH_CLASSES.indexOf(classAt(phones, t + d))] = 1));
  x[NIN - 1] = 1;
  return x;
}

/** Rows (inputs, outputs relative to rest, scaled per speaker) for every face frame. */
function dataset(clips, rest, scale) {
  const X = [];
  const Y = [];
  for (const c of clips) {
    for (const f of c.face) {
      if (!f.v) continue;
      X.push(inputRow(c.phones, f.t));
      Y.push(OUTPUTS.map((k) => (f.v[k] - rest[c.talker][k]) / scale[c.talker][k]));
    }
  }
  return { X, Y };
}

/** Per-speaker spread of each output during speech, relative to the average speaker (people open their mouths by different amounts). */
function speakerScales(clips, rest) {
  const spread = {};
  for (const c of clips) {
    for (const f of c.face) {
      if (!f.v) continue;
      const s = (spread[c.talker] ??= Object.fromEntries(OUTPUTS.map((k) => [k, []])));
      for (const k of OUTPUTS) s[k].push(Math.abs(f.v[k] - rest[c.talker][k]));
    }
  }
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const per = Object.fromEntries(Object.entries(spread).map(([t, s]) => [t, Object.fromEntries(OUTPUTS.map((k) => [k, mean(s[k])]))]));
  const avg = Object.fromEntries(OUTPUTS.map((k) => [k, mean(Object.values(per).map((p) => p[k]))]));
  return Object.fromEntries(Object.entries(per).map(([t, p]) => [t, Object.fromEntries(OUTPUTS.map((k) => [k, p[k] / avg[k] || 1]))]));
}

/** Ridge regression, one weight vector per output (normal equations + Cholesky). */
function ridge(X, Y, lambda = 3) {
  const n = X[0].length;
  const A = Array.from({ length: n }, () => new Float64Array(n));
  const B = Array.from({ length: Y[0].length }, () => new Float64Array(n));
  for (let r = 0; r < X.length; r++) {
    const x = X[r];
    const nz = [];
    for (let i = 0; i < n; i++) if (x[i]) nz.push(i);
    for (const i of nz) {
      for (const j of nz) A[i][j] += x[i] * x[j];
      for (let o = 0; o < Y[r].length; o++) B[o][i] += x[i] * Y[r][o];
    }
  }
  for (let i = 0; i < n - 1; i++) A[i][i] += lambda; // not the bias
  A[n - 1][n - 1] += 1e-6;
  const L = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      L[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / L[j][j];
    }
  }
  return B.map((b) => {
    const z = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = b[i];
      for (let k = 0; k < i; k++) s -= L[i][k] * z[k];
      z[i] = s / L[i][i];
    }
    const w = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = z[i];
      for (let k = i + 1; k < n; k++) s -= L[k][i] * w[k];
      w[i] = s / L[i][i];
    }
    return w;
  });
}

const dot = (w, x) => {
  let s = 0;
  for (let i = 0; i < x.length; i++) if (x[i]) s += w[i] * x[i];
  return s;
};
export function corr(a, b) {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) ** 2;
    sbb += (b[i] - mb) ** 2;
  }
  return sab / Math.sqrt(saa * sbb);
}

/** The first `n` clips (by id) of each speaker are kept out of training: scripts/avatar-measure.mjs evaluates on them. */
export function evaluationClip(clip, n = 8) {
  return clip.rank < n;
}

export async function trainMouth({ holdout = false, keepOut = 8 } = {}) {
  const loaded = await loadGrid();
  const byTalker = {};
  for (const c of loaded) (byTalker[c.talker] ??= []).push(c);
  for (const list of Object.values(byTalker)) list.sort((a, b) => a.id.localeCompare(b.id)).forEach((c, i) => (c.rank = i));
  const clips = loaded.filter((c) => !evaluationClip(c, keepOut));
  const rest = restPoses(clips);
  const scale = speakerScales(clips, rest);
  const talkers = [...new Set(clips.map((c) => c.talker))];
  if (holdout) {
    const results = {};
    for (const t of talkers) {
      const train = dataset(clips.filter((c) => c.talker !== t), rest, scale);
      const test = dataset(clips.filter((c) => c.talker === t), rest, scale);
      const W = ridge(train.X, train.Y);
      results[t] = Object.fromEntries(OUTPUTS.map((k, o) => [k, corr(test.X.map((x) => dot(W[o], x)), test.Y.map((y) => y[o]))]));
    }
    return { talkers, results };
  }
  const all = dataset(clips, rest, scale);
  const W = ridge(all.X, all.Y);
  const restAvg = Object.fromEntries(MOUTH_FEATURES.map((k) => [k, talkers.reduce((a, t) => a + rest[t][k], 0) / talkers.length]));
  // typical size of each movement (mean absolute deviation from rest while recorded)
  const spread = Object.fromEntries(OUTPUTS.map((k, o) => [k, all.Y.reduce((a, y) => a + Math.abs(y[o]), 0) / all.Y.length]));
  return { talkers, clips: clips.length, frames: all.X.length, W, restAvg, spread };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const opt = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
  if (opt.holdout) {
    const { results } = await trainMouth({ holdout: true });
    console.log('held-out speaker   ' + OUTPUTS.map((k) => k.padStart(10)).join(''));
    for (const [t, r] of Object.entries(results)) console.log(`${t.padEnd(18)} ${OUTPUTS.map((k) => r[k].toFixed(2).padStart(10)).join('')}`);
  } else {
    const m = await trainMouth();
    const out = opt.out ?? fileURLToPath(new URL('../../public/js/mouth-model.js', import.meta.url));
    const weights = Object.fromEntries(OUTPUTS.map((k, o) => [k, Array.from(m.W[o], (v) => +v.toFixed(5))]));
    writeFileSync(
      out,
      `// How real mouths move while speaking, learned by tests/lipsync/train-mouth.mjs from
// ${m.clips} GRID corpus videos (${m.talkers.length} speakers, ${m.frames} frames; the first 8 clips of
// each speaker are kept out for scripts/avatar-measure.mjs; GRID is CC BY 4.0,
// Cooke et al. 2006) measured with MediaPipe Face Landmarker.
// For each output, a linear model over the phoneme class at each offset around t
// (one-hot, OFFSETS × MOUTH_CLASSES, then a bias). Outputs are relative to the rest
// pose, for an average speaker. Do not edit by hand; re-run the training instead.
export const MOUTH_CLASSES = ${JSON.stringify(MOUTH_CLASSES)};
export const CLASS_OF = ${JSON.stringify(CLASS_OF)};
export const OFFSETS = ${JSON.stringify(OFFSETS)};
export const OUTPUTS = ${JSON.stringify(OUTPUTS)};
export const REST = ${JSON.stringify(Object.fromEntries(Object.entries(m.restAvg).map(([k, v]) => [k, +v.toFixed(4)])))};
export const SPREAD = ${JSON.stringify(Object.fromEntries(Object.entries(m.spread).map(([k, v]) => [k, +v.toFixed(4)])))};
export const WEIGHTS = ${JSON.stringify(weights)};
`,
    );
    console.log(`wrote ${out} (${m.clips} clips, ${m.frames} frames)`);
  }
}
