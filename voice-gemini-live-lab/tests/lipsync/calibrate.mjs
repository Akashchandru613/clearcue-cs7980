// Trains the lip-sync aligner's acoustic model from speech with known word timings.
//
//   node tests/lipsync/calibrate.mjs <corpus-dir> [--sentences=0-19] [--voices=A,B] [--out=public/js/lipsync-model.js]
//
// The corpus comes from scripts/make-lipsync-corpus.sh. Within each known word,
// the word's phonemes are aligned to the frames (Viterbi), and every phoneme part
// gets a diagonal Gaussian over the frame features plus a typical duration. The
// first pass uses simple hand-set sound-class scores; later passes re-align with
// the model from the previous pass.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LipSyncTimeline, ALIGN_MODEL } from '../../public/js/lipsync.js';
import { textToWords, VOWEL_PHONES } from '../../public/js/g2p-en.js';
import { readWav } from './wav.mjs';

const { phoneLayout, loglik, prepareModel, FEATURES } = ALIGN_MODEL;
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');
const ls = (x) => (x > 0 ? -Math.log1p(Math.exp(-x)) : x - Math.log1p(Math.exp(x)));

// ---- first-pass sound-class scores ---------------------------------------------
function classScore(f, cls) {
  const [rel, midRel, , hf, voicing] = f.x;
  const loud = (th, w = 3) => ls((rel - th) / w);
  const quiet = (th, w = 3) => ls((th - rel) / w);
  const voiced = ls((voicing - 0.5) / 0.08);
  const unvoiced = ls((0.55 - voicing) / 0.08);
  const dark = ls((0.45 - hf) / 0.07);
  const bright = (th) => ls((hf - th) / 0.07);
  switch (cls) {
    case 'SIL': return quiet(-30);
    case 'VOW': return loud(-14) + voiced + dark + ls((midRel + 15) / 3);
    case 'APP': return loud(-24) + voiced + dark + 0.5 * quiet(-2);
    case 'NAS': return loud(-30) + voiced + ls((0.35 - hf) / 0.07) + ls((-9 - midRel) / 3);
    case 'STOP': return Math.max(ls((-13 - midRel) / 3) + quiet(-8), bright(0.45) + unvoiced + quiet(-4));
    case 'SFR': return bright(0.55) + loud(-32, 4);
    case 'WFR': return quiet(-5) + Math.max(bright(0.35) + loud(-40, 4), voiced + ls((-10 - midRel) / 3));
    default: return quiet(-3) + Math.max(unvoiced + loud(-35, 4), 0.5 * classScore(f, 'VOW'));
  }
}
function classOf(ph, part) {
  if (VOWEL_PHONES.has(ph)) return 'VOW';
  if ('L R W Y'.split(' ').includes(ph)) return 'APP';
  if (['M', 'N', 'NG'].includes(ph)) return 'NAS';
  if (['P', 'B', 'T', 'D', 'K', 'G'].includes(ph)) return 'STOP';
  if (ph === 'CH' || ph === 'JH') return part ? 'SFR' : 'STOP';
  if (['S', 'Z', 'SH', 'ZH'].includes(ph)) return 'SFR';
  if (ph === 'HH') return 'HH';
  return 'WFR';
}

// ---- corpus --------------------------------------------------------------------
function range(spec, n) {
  if (!spec) return null;
  const out = new Set();
  for (const part of String(spec).split(',')) {
    const [a, b] = part.split('-').map(Number);
    for (let i = a; i <= (b ?? a); i++) out.add(i);
  }
  return out;
}

export function loadCorpus(dir, { sentences = null, voices = null } = {}) {
  const lines = readFileSync(path.join(dir, 'sentences.txt'), 'utf8').split('\n');
  const clips = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.wav')).sort()) {
    const base = file.replace(/\.wav$/, '');
    const idx = Number(base.slice(0, 2));
    const voice = base.slice(3);
    if (sentences && !sentences.has(idx)) continue;
    if (voices && !voices.has(voice)) continue;
    const marks = JSON.parse(readFileSync(path.join(dir, `${base}.marks.json`), 'utf8'));
    const gt = marks.marks.filter((m) => m.kind === 'range').map((m) => ({ text: norm(m.text), t: m.samplesSoFar / marks.rate }));
    const words = textToWords(lines[idx]);
    if (words.length !== gt.length || words.some((w, i) => norm(w.text) !== gt[i].text)) continue; // tokenisation differs
    const { samples, rate } = readWav(path.join(dir, file));
    const tl = new LipSyncTimeline({ sampleRate: rate });
    tl.useTranscript = false;
    const chunk = Math.round(rate * 0.16);
    for (let i = 0; i < samples.length; i += chunk) tl.push(samples.subarray(i, i + chunk), i / rate, rate);
    clips.push({ base, voice, frames: tl.frames, words, starts: gt.map((g) => g.t) });
  }
  return clips;
}

/** Align one word's phonemes (then an optional pause) to its frames; returns [ph, part] per frame (null = pause). */
function alignWord(frames, phones, score) {
  const st = [];
  phones.forEach((ph) => phoneLayout(ph).forEach((part) => st.push([ph, part])));
  st.push(null);
  const S = st.length;
  const T = frames.length;
  if (T < S - 1) return null;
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

// Rare phonemes borrow from a similar one.
const BACKOFF = { ZH: 'SH', OY: 'OW', JH: 'CH', NG: 'N', UH: 'UW' };
const FLOOR = [2.5, 2.5, 2.5, 0.04, 0.06, 0.25, 0.25, 0.06];

export function estimate(clips, model) {
  const score = model
    ? (f, st) => loglik(f, st ? model[st[0]]?.[st[1]] ?? model.AH[0] : model.SIL[0])
    : (f, st) => classScore(f, st ? classOf(st[0], st[1]) : 'SIL');
  const groups = new Map(); // "PH:part" → frames
  const durations = new Map();
  const push = (key, f) => (groups.get(key) ?? groups.set(key, []).get(key)).push(f);
  for (const clip of clips) {
    const F = clip.frames;
    for (const f of F) if (f.t < clip.starts[0] - 0.02) push('SIL:0', f);
    clip.words.forEach((w, i) => {
      const a = clip.starts[i];
      const b = i + 1 < clip.starts.length ? clip.starts[i + 1] : Infinity;
      const frames = F.filter((f) => f.t >= a && f.t < b);
      const labels = alignWord(frames, w.phones, score);
      if (!labels) return;
      let run = null;
      labels.forEach((l, t) => {
        if (!l) return push('SIL:0', frames[t]);
        push(`${l[0]}:${l[1]}`, frames[t]);
      });
      // phoneme durations (frames per occurrence)
      let k = 0;
      for (const ph of w.phones) {
        const n = labels.filter((l, t) => l && l[0] === ph).length / w.phones.filter((p) => p === ph).length;
        (durations.get(ph) ?? durations.set(ph, []).get(ph)).push(n);
        k++;
      }
      void run;
    });
  }
  const table = {};
  const stat = (frames, d) => {
    const xs = frames.map((f) => f.x[d]).filter((v) => v != null && Number.isFinite(v));
    if (xs.length < 5) return [d < 5 ? 0 : 0, 1, xs.length];
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length;
    return [m, Math.max(FLOOR[d], Math.sqrt(v) * 1.1), xs.length];
  };
  for (const [key, frames] of groups) {
    const [ph, part] = key.split(':');
    if (frames.length < 25) continue;
    const ms = FEATURES.map((_, d) => stat(frames, d));
    (table[ph] ??= [])[Number(part)] = {
      m: ms.map(([m]) => +m.toFixed(3)),
      s: ms.map(([, s]) => +s.toFixed(3)),
      pf: +(frames.filter((f) => f.x[5] != null).length / frames.length).toFixed(3),
      n: frames.length,
    };
  }
  // every part the layout needs: borrow from a similar phoneme, or reuse the previous part
  for (const ph of new Set([...Object.keys(table), ...Object.keys(BACKOFF)])) {
    if (ph === 'SIL') continue;
    const needed = Math.max(...phoneLayout(ph)) + 1;
    const parts = table[ph] ?? [];
    for (let k = 0; k < needed; k++) parts[k] ??= (BACKOFF[ph] && table[BACKOFF[ph]]?.[k]) || parts[k - 1] || table[BACKOFF[ph]]?.[0];
    table[ph] = parts;
  }
  const duration = {};
  for (const [ph, ns] of durations) duration[ph] = +(ns.reduce((a, b) => a + b, 0) / ns.length).toFixed(1);
  return { table, duration };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  const opt = Object.fromEntries(process.argv.slice(3).map((a) => a.replace(/^--/, '').split('=')));
  const clips = loadCorpus(dir, { sentences: range(opt.sentences), voices: opt.voices ? new Set(opt.voices.split(',')) : null });
  console.log(`${clips.length} clips`);
  let model = null;
  let result;
  for (let pass = 0; pass < 4; pass++) {
    result = estimate(clips, model);
    model = prepareModel(result.table);
    console.log(`pass ${pass}: ${Object.keys(result.table).length} phonemes`);
  }
  const out = opt.out ?? fileURLToPath(new URL('../../public/js/lipsync-model.js', import.meta.url));
  const lines = Object.entries(result.table)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ph, parts]) => `  ${ph}: [\n${parts.map((p) => `    { m: [${p.m.join(', ')}], s: [${p.s.join(', ')}], pf: ${p.pf} },`).join('\n')}\n  ],`);
  writeFileSync(
    out,
    `// Acoustic model for the lip-sync aligner (lipsync.js), generated by
// tests/lipsync/calibrate.mjs from ${clips.length} clips with known word timings.
// Per phoneme part: mean (m) and spread (s) of the frame features
// [${FEATURES.join(', ')}], and pf = share of frames with formants.
// Do not edit by hand; re-run the calibration instead.
export const PHONE_MODEL = {
${lines.join('\n')}
};

// Typical phoneme durations in 10 ms frames.
export const PHONE_DURATION = ${JSON.stringify(result.duration).replace(/"(\w+)":/g, '$1: ').replace(/,/g, ', ')};
`,
  );
  console.log(`wrote ${out}`);
}
