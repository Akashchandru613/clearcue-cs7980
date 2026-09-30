// Retargeting calibration: how each of the avatar's ARKit mouth shapes shows up in
// MediaPipe's measurements (lip gap, width, pucker, …), so the human mouth motion
// learned from GRID (public/js/mouth-model.js) can be reproduced on this face.
//
//   node scripts/avatar-calibrate.mjs [--characters=maria,ben] [--out=public/js/mouth-retarget.js]
//
// For each shape: response = (measurement at weight 0.6 − at rest) / 0.6.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openAvatarPage } from './avatar-page.mjs';

// Mouth shapes the retargeting may combine. On the Rocketbox patients the FACS
// action units move the lips the way people do; their ARKit pucker/funnel and "oo"
// viseme barely change the face, and mouthRollLower shows a dark artifact, so
// those are left out (see the contact sheet in the README's lip-sync section).
// (Smiling is left to the emotion presets.)
export const RETARGET_SHAPES = ['AU_26_JawDrop', 'AU_25_LipsPart', 'AU_18_LipPuckerer', 'AU_22_LipFunneler', 'AU_24_LipPressor', 'AU_23_LipTightener', 'AU_20_LipStretcher', 'AU_16_LowerLipDepressor', 'AU_10_UpperLipRaiser', 'viseme_ff', 'viseme_pp'];
const FEATURES = ['open', 'width', 'jawOpen', 'mouthClose', 'pucker', 'funnel', 'press', 'rollLower', 'rollUpper', 'stretch', 'lowerDown', 'upperUp'];

function features(frame) {
  const b = frame.bs;
  const avg = (k) => ((b[`${k}Left`] ?? 0) + (b[`${k}Right`] ?? 0)) / 2;
  return {
    open: frame.mouth.open, width: frame.mouth.width, jawOpen: b.jawOpen, mouthClose: b.mouthClose, pucker: b.mouthPucker, funnel: b.mouthFunnel,
    press: avg('mouthPress'), rollLower: b.mouthRollLower, rollUpper: b.mouthRollUpper, stretch: avg('mouthStretch'), lowerDown: avg('mouthLowerDown'), upperUp: avg('mouthUpperUp'),
  };
}

const opt = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const characters = (opt.characters ?? 'maria,ben').split(',');
const result = {};
let port = 8796;
for (const character of characters) {
  const page = await openAvatarPage({ character, port: port++, debugPort: 9340 + port });
  const raw = await page.evaluate(`window.avatarTest.shapeResponse(${JSON.stringify(RETARGET_SHAPES)}, [0, 0.3, 0.6])`);
  page.close();
  const rest = features(raw[RETARGET_SHAPES[0]][0].frame);
  const R = Object.fromEntries(FEATURES.map((f) => [f, []]));
  const linearity = [];
  for (const shape of RETARGET_SHAPES) {
    const [, half, full] = raw[shape].map((x) => (x.frame ? features(x.frame) : null));
    for (const f of FEATURES) {
      const slope = full ? (full[f] - rest[f]) / 0.6 : 0;
      R[f].push(+slope.toFixed(4));
      if (half && full && Math.abs(slope) > 0.05) linearity.push(((half[f] - rest[f]) / 0.3) / slope);
    }
  }
  result[character] = { rest: Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, +v.toFixed(4)])), R };
  const lin = linearity.sort((a, b) => a - b);
  console.log(`${character}: slope at 0.3 vs 0.6, median ratio ${lin[lin.length >> 1]?.toFixed(2)} (1 = linear)`);
  console.log('feature'.padEnd(11) + RETARGET_SHAPES.map((s) => s.replace('mouth', '').slice(0, 9).padStart(10)).join(''));
  for (const f of FEATURES) console.log(f.padEnd(11) + R[f].map((x) => x.toFixed(2).padStart(10)).join(''));
}
const out = opt.out ?? fileURLToPath(new URL('../public/js/mouth-retarget.js', import.meta.url));
writeFileSync(
  out,
  `// How each ARKit mouth shape of the built-in 3D patients shows up in MediaPipe's
// face measurements, from scripts/avatar-calibrate.mjs (rendered and measured
// headlessly). R[feature][i] = change in that measurement per unit weight of
// SHAPES[i] ("*" = left and right together). Do not edit by hand.
export const SHAPES = ${JSON.stringify(RETARGET_SHAPES)};
export const RETARGET = ${JSON.stringify(result, null, 1)};
`,
);
console.log(`wrote ${out}`);
