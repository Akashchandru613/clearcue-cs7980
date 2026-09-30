// What real mouths do, from the GRID videos (MediaPipe measurements + phoneme alignment):
//   node tests/lipsync/human-mouth.mjs [--out=.cache/grid.nosync/human-mouth.json]
// Reports, relative to each speaker's rest pose:
//   • the visual lag: the offset between the acoustic phoneme centre and the mouth
//     frame that best explains it (positive = the mouth shape comes after the sound);
//   • per phoneme: the mean mouth shape at that moment (lip gap, width, jaw, pucker …);
//   • bilabial closures: when the lips are most closed relative to the m/b/p sound.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadGrid, faceAt, MOUTH_FEATURES } from './grid.mjs';

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
};

/** Each speaker's rest pose: median features over frames ≥ 0.25 s away from any word. */
export function restPoses(clips) {
  const byTalker = {};
  for (const c of clips) {
    const spoken = c.words.filter((w) => w.word !== 'sil' && w.word !== 'sp');
    const from = spoken[0].start - 0.25;
    const to = spoken[spoken.length - 1].end + 0.25;
    for (const f of c.face) if (f.v && (f.t < from || f.t > to)) (byTalker[c.talker] ??= []).push(f.v);
  }
  const rest = {};
  for (const [talker, vs] of Object.entries(byTalker)) rest[talker] = Object.fromEntries(MOUTH_FEATURES.map((k) => [k, median(vs.map((v) => v[k]))]));
  return rest;
}

/** Feature deltas from rest at each phoneme centre (+ lag). */
export function phoneSamples(clips, rest, lag = 0) {
  const out = [];
  for (const c of clips) {
    for (const p of c.phones) {
      const t = (p.start + p.end) / 2 + lag;
      const v = {};
      let ok = true;
      for (const k of MOUTH_FEATURES) {
        const x = faceAt(c.face, t, k);
        if (x == null) ok = false;
        else v[k] = x - rest[c.talker][k];
      }
      if (ok) out.push({ ph: p.ph, talker: c.talker, dur: p.end - p.start, v });
    }
  }
  return out;
}

/** Share of variance in a feature explained by "which phoneme it is" (between-phoneme R²). */
function explained(samples, key) {
  const all = samples.map((s) => s.v[key]);
  const m = mean(all);
  const total = all.reduce((a, x) => a + (x - m) ** 2, 0);
  const groups = {};
  for (const s of samples) (groups[s.ph] ??= []).push(s.v[key]);
  let within = 0;
  for (const xs of Object.values(groups)) {
    const gm = mean(xs);
    within += xs.reduce((a, x) => a + (x - gm) ** 2, 0);
  }
  return 1 - within / total;
}

export function analyseHumans(clips) {
  const rest = restPoses(clips);
  // 1. visual lag: which offset makes the phoneme identity explain the mouth best
  const lags = [];
  for (let lag = -0.12; lag <= 0.1201; lag += 0.01) {
    const s = phoneSamples(clips, rest, lag);
    lags.push({ lag: +lag.toFixed(2), open: explained(s, 'open'), width: explained(s, 'width'), pucker: explained(s, 'pucker') });
  }
  const best = lags.reduce((a, b) => (b.open + b.width > a.open + a.width ? b : a));
  // 2. per-phoneme shapes at that lag
  const samples = phoneSamples(clips, rest, best.lag);
  const phones = {};
  for (const s of samples) (phones[s.ph] ??= []).push(s);
  const table = {};
  for (const [ph, ss] of Object.entries(phones)) {
    table[ph] = { n: ss.length, dur: +mean(ss.map((s) => s.dur)).toFixed(3) };
    for (const k of MOUTH_FEATURES) table[ph][k] = +mean(ss.map((s) => s.v[k])).toFixed(4);
  }
  // 3. bilabial closures: time of the smallest lip gap around each m/b/p, relative to the sound
  const closure = { fromStart: [], fromEnd: [], minOpen: [] };
  for (const c of clips) {
    for (const p of c.phones) {
      if (!['M', 'B', 'P'].includes(p.ph)) continue;
      let bestT = null;
      let bestOpen = Infinity;
      for (let t = p.start - 0.15; t <= p.end + 0.15; t += 0.005) {
        const o = faceAt(c.face, t, 'open');
        if (o != null && o < bestOpen) [bestOpen, bestT] = [o, t];
      }
      if (bestT == null) continue;
      closure.fromStart.push(bestT - p.start);
      closure.fromEnd.push(bestT - p.end);
      closure.minOpen.push(bestOpen - rest[c.talker].open);
    }
  }
  return {
    clips: clips.length,
    talkers: Object.keys(rest),
    rest,
    lags,
    lag: best.lag,
    phones: table,
    closure: { n: closure.fromStart.length, medianFromStart: median(closure.fromStart), medianFromEnd: median(closure.fromEnd), medianOpenVsRest: median(closure.minOpen) },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const opt = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
  const clips = await loadGrid();
  const r = analyseHumans(clips);
  console.log(`${r.clips} clips, talkers ${r.talkers.join(' ')}`);
  console.log('lag (s)   R² open  width  pucker');
  for (const l of r.lags) console.log(`${String(l.lag).padStart(6)}   ${l.open.toFixed(3)}  ${l.width.toFixed(3)}  ${l.pucker.toFixed(3)}`);
  console.log(`best lag ${r.lag} s`);
  console.log('closures:', r.closure);
  const order = Object.entries(r.phones).sort((a, b) => b[1].open - a[1].open);
  console.log('ph     n   open    width   jawOpen pucker  funnel  press   stretch smile');
  for (const [ph, t] of order) console.log(`${ph.padEnd(4)} ${String(t.n).padStart(4)}  ${[t.open, t.width, t.jawOpen, t.pucker, t.funnel, t.press, t.stretch, t.smile].map((x) => x.toFixed(3).padStart(6)).join('  ')}`);
  writeFileSync(opt.out ?? fileURLToPath(new URL('../../.cache/grid.nosync/human-mouth.json', import.meta.url)), JSON.stringify(r, null, 1));
}
