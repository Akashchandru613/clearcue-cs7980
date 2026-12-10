// How closely the avatar's mouth follows real people saying the same sentences.
//
//   node tests/lipsync/compare-avatar.mjs <variant> [<variant> …]
//
// <variant> is a folder under .cache/grid.nosync/avatar-face/ written by
// scripts/avatar-measure.mjs. Both the avatar and the GRID speaker are measured
// with MediaPipe; each track is taken relative to its own rest pose, and per
// clip we report the correlation over time (does the mouth move when and how the
// person's does) and the amplitude ratio (does it move as much).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GRID_DIR, mouthVector } from './grid.mjs';

const FEATURES = ['open', 'width', 'jawOpen', 'pucker', 'funnel', 'press', 'lowerDown', 'upperUp', 'stretch'];
const median = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
};
function corr(a, b) {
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
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : NaN;
}
const std = (xs) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length);
};

export function compareVariant(variant) {
  const dir = path.join(GRID_DIR, 'avatar-face', variant);
  const perFeature = Object.fromEntries(FEATURES.map((k) => [k, { r: [], amp: [] }]));
  let clips = 0;
  for (const talker of readdirSync(dir).sort()) {
    for (const file of readdirSync(path.join(dir, talker))) {
      const humanFile = path.join(GRID_DIR, 'face', talker, file);
      if (!existsSync(humanFile)) continue;
      const avatar = JSON.parse(readFileSync(path.join(dir, talker, file), 'utf8')).frames.map(mouthVector);
      const human = JSON.parse(readFileSync(humanFile, 'utf8')).frames.map(mouthVector);
      const n = Math.min(avatar.length, human.length);
      const idx = [...Array(n).keys()].filter((i) => avatar[i] && human[i]);
      if (idx.length < 40) continue;
      clips++;
      for (const k of FEATURES) {
        const a = idx.map((i) => avatar[i][k]);
        const h = idx.map((i) => human[i][k]);
        perFeature[k].r.push(corr(a, h));
        const sh = std(h);
        if (sh > 1e-4) perFeature[k].amp.push(std(a) / sh);
      }
    }
  }
  return { clips, features: Object.fromEntries(FEATURES.map((k) => [k, { r: median(perFeature[k].r), amp: median(perFeature[k].amp) }])) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const variants = process.argv.slice(2);
  console.log('correlation with the human speaker over time (median per clip); amplitude ratio avatar/human in brackets');
  console.log('variant'.padEnd(14) + FEATURES.map((k) => k.padStart(14)).join(''));
  for (const v of variants) {
    const r = compareVariant(v);
    console.log(`${v} (${r.clips})`.padEnd(14) + FEATURES.map((k) => `${r.features[k].r.toFixed(2)} [${r.features[k].amp.toFixed(1)}]`.padStart(14)).join(''));
  }
}
