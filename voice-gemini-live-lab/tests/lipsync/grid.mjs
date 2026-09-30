// GRID corpus helpers: clips with audio, word timings, phoneme alignment and
// MediaPipe face measurements (see scripts/fetch_grid_subset.py, grid_frames.py
// and face-measure.mjs).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LipSyncTimeline, ALIGN_MODEL } from '../../public/js/lipsync.js';
import { wordToPhones } from '../../public/js/g2p-en.js';
import { readWav } from './wav.mjs';

export const GRID_DIR = fileURLToPath(new URL('../../.cache/grid.nosync/', import.meta.url));
const { phoneLayout, loglik, prepareModel } = ALIGN_MODEL;

// GRID letters are spoken as letter names (British: "zed")
const LETTERS = {
  a: 'EY', b: 'B IY', c: 'S IY', d: 'D IY', e: 'IY', f: 'EH F', g: 'JH IY', h: 'EY CH', i: 'AY', j: 'JH EY', k: 'K EY', l: 'EH L', m: 'EH M',
  n: 'EH N', o: 'OW', p: 'P IY', q: 'K Y UW', r: 'AA R', s: 'EH S', t: 'T IY', u: 'Y UW', v: 'V IY', x: 'EH K S', y: 'W AY', z: 'Z EH D',
};
export const gridPhones = (word) => (word.length === 1 && LETTERS[word] ? LETTERS[word].split(' ') : wordToPhones(word));

/**
 * GRID's audio_25k files are trimmed to the speech: each is exactly the span from
 * the first word's start to the last word's end (in the 3 s video timeline) plus
 * 20 ms. Taking that 20 ms as split before and after, the audio starts 10 ms
 * before the first word (±10 ms).
 */
export function gridAudioOffset(words) {
  const spoken = words.filter((w) => w.word !== 'sil' && w.word !== 'sp');
  return spoken[0].start - 0.01;
}

/** Mouth features compared between people and the avatar (all from MediaPipe). */
export const MOUTH_FEATURES = ['open', 'width', 'jaw', 'jawOpen', 'mouthClose', 'pucker', 'funnel', 'press', 'rollLower', 'rollUpper', 'stretch', 'smile', 'lowerDown', 'upperUp'];
export function mouthVector(frame) {
  if (!frame?.found) return null;
  const b = frame.bs;
  const avg = (k) => ((b[`${k}Left`] ?? 0) + (b[`${k}Right`] ?? 0)) / 2;
  return {
    open: frame.mouth.open, width: frame.mouth.width, jaw: frame.mouth.jaw, jawOpen: b.jawOpen, mouthClose: b.mouthClose, pucker: b.mouthPucker, funnel: b.mouthFunnel,
    press: avg('mouthPress'), rollLower: b.mouthRollLower, rollUpper: b.mouthRollUpper, stretch: avg('mouthStretch'), smile: avg('mouthSmile'), lowerDown: avg('mouthLowerDown'), upperUp: avg('mouthUpperUp'),
  };
}

/** Viterbi of one word's phonemes (no skips) over its frames → [ph, part] per frame (null = trailing pause). */
function alignWord(frames, phones, model) {
  const st = [];
  phones.forEach((ph) => phoneLayout(ph).forEach((part) => st.push([ph, part])));
  st.push(null);
  const S = st.length;
  const T = frames.length;
  if (T < S - 1) return null;
  const score = (f, s) => loglik(f, s ? (model[s[0]] ?? model.AH)[Math.min(s[1], (model[s[0]] ?? model.AH).length - 1)] : model.SIL[0]);
  let prev = new Float64Array(S).fill(-Infinity);
  prev[0] = score(frames[0], st[0]);
  const back = new Int32Array(T * S);
  for (let t = 1; t < T; t++) {
    const cur = new Float64Array(S).fill(-Infinity);
    for (let s = 0; s < S; s++) {
      let best = prev[s];
      let arg = s;
      if (s > 0 && prev[s - 1] > best) [best, arg] = [prev[s - 1], s - 1];
      cur[s] = best + score(frames[t], st[s]);
      back[t * S + s] = arg;
    }
    prev = cur;
  }
  let s = prev[S - 1] > prev[S - 2] ? S - 1 : S - 2;
  const out = new Array(T);
  for (let t = T - 1; t >= 0; t--) {
    out[t] = st[s];
    if (t) s = back[t * S + s];
  }
  return out;
}

/**
 * Loads GRID clips that have audio, word timings and face measurements.
 * @returns {{ talker, id, words: {word, start, end}[], phones: {ph, word, start, end}[], face: {t, v}[] }[]}
 */
export async function loadGrid({ talkers = null, limit = Infinity, faceDir = path.join(GRID_DIR, 'face') } = {}) {
  const { PHONE_MODEL } = await import('../../public/js/lipsync-model.js');
  const model = prepareModel(PHONE_MODEL);
  const clips = [];
  const clipRoot = path.join(GRID_DIR, 'clips');
  for (const talker of readdirSync(clipRoot).sort()) {
    if (talkers && !talkers.includes(talker)) continue;
    let n = 0;
    for (const file of readdirSync(path.join(clipRoot, talker)).filter((f) => f.endsWith('.align')).sort()) {
      if (n >= limit) break;
      const id = file.slice(0, -6);
      const faceFile = path.join(faceDir, talker, `${id}.json`);
      const wavFile = path.join(clipRoot, talker, `${id}.wav`);
      if (!existsSync(faceFile) || !existsSync(wavFile)) continue;
      const words = readFileSync(path.join(clipRoot, talker, file), 'utf8')
        .trim()
        .split('\n')
        .map((l) => l.trim().split(/\s+/))
        .map(([a, b, w]) => ({ word: w, start: Number(a) / 25000, end: Number(b) / 25000 }));
      const { samples, rate } = readWav(wavFile);
      const tl = new LipSyncTimeline({ sampleRate: rate });
      tl.useTranscript = false;
      const chunk = Math.round(rate * 0.16);
      const offset = gridAudioOffset(words);
      for (let i = 0; i < samples.length; i += chunk) tl.push(samples.subarray(i, i + chunk), offset + i / rate, rate);
      const phones = [];
      for (const w of words) {
        if (w.word === 'sil' || w.word === 'sp') continue;
        const frames = tl.frames.filter((f) => f.t >= w.start && f.t < w.end);
        const labels = alignWord(frames, gridPhones(w.word), model);
        if (!labels) continue;
        let cur = null;
        labels.forEach((l, i) => {
          if (!l) return (cur = null);
          if (cur && cur.ph === l[0] && cur.idx === phones.length - 1 && !l.newPhone) cur.end = frames[i].t + 0.005;
          else {
            cur = { ph: l[0], word: w.word, start: frames[i].t - 0.005, end: frames[i].t + 0.005, idx: phones.length };
            phones.push(cur);
          }
        });
      }
      const measured = JSON.parse(readFileSync(faceFile, 'utf8'));
      const face = measured.frames.map((f) => ({ t: f.t, v: mouthVector(f) }));
      clips.push({ talker, id, words, phones, face, frames: tl.frames });
      n++;
    }
  }
  return clips;
}

/** Linear interpolation of a face feature track at time t (null if no face nearby). */
export function faceAt(face, t, key) {
  const fps = face.length > 1 ? 1 / (face[1].t - face[0].t) : 25;
  const x = t * fps;
  const i = Math.floor(x);
  const a = face[i]?.v;
  const b = face[i + 1]?.v;
  if (!a || !b) return a?.[key] ?? b?.[key] ?? null;
  return a[key] + (b[key] - a[key]) * (x - i);
}
