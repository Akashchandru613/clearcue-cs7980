// Side-by-side reference sheet: a GRID speaker's mouth at the key sound of each
// word, next to the 3D patient saying the same audio and transcript with the
// model's visemes and with the learned motion.
//
//   node scripts/lipsync-sheet.mjs <talker> <clip> <out-dir>
//
// Writes <out-dir>/human-<i>.jpg, visemes-<i>.jpg, learned-<i>.jpg and labels.json
// (compose them with scripts/lipsync-sheet.py).
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAvatarPage } from './avatar-page.mjs';
import { loadGrid } from '../tests/lipsync/grid.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [talker, clipId, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const clip = (await loadGrid({ talkers: [talker] })).find((c) => c.id === clipId);
// the most visible sound of each word: lip closure, lip-teeth, rounding, then the vowel
const PRIORITY = ['B', 'P', 'M', 'F', 'V', 'W', 'UW', 'OW', 'AO', 'CH', 'JH', 'AA', 'AY', 'EY', 'AW', 'EH', 'IY', 'IH', 'AH', 'R', 'S', 'Z', 'T', 'D', 'N', 'L', 'K', 'G', 'TH', 'Y'];
const picks = [];
for (const w of clip.words.filter((x) => x.word !== 'sil' && x.word !== 'sp')) {
  const phones = clip.phones.filter((p) => p.start >= w.start - 0.01 && p.end <= w.end + 0.01);
  phones.sort((a, b) => PRIORITY.indexOf(a.ph) - PRIORITY.indexOf(b.ph));
  if (phones[0]) picks.push({ word: w.word, ph: phones[0].ph, t: Math.round(((phones[0].start + phones[0].end) / 2) * 25) / 25 });
}
// human frames
picks.forEach((p, i) => copyFileSync(path.join(ROOT, '.cache/grid.nosync/frames', talker, clipId, `${String(Math.round(p.t * 25)).padStart(3, '0')}.jpg`), path.join(outDir, `human-${i}.jpg`)));
// avatar frames (same audio and transcript, as scripts/avatar-measure.mjs feeds them)
const LETTER_WORDS = { a: 'ay', b: 'bee', c: 'see', d: 'dee', e: 'ee', f: 'eff', g: 'jee', h: 'aitch', i: 'eye', j: 'jay', k: 'kay', l: 'el', m: 'em', n: 'en', o: 'oh', p: 'pee', q: 'cue', r: 'ar', s: 'ess', t: 'tee', u: 'you', v: 'vee', x: 'ex', y: 'why', z: 'zed' };
const text = clip.words.filter((x) => x.word !== 'sil' && x.word !== 'sp').map((x) => (x.word.length === 1 ? LETTER_WORDS[x.word] : x.word)).join(' ');
const wav = readFileSync(path.join(ROOT, '.cache/grid.nosync/clips', talker, `${clipId}.wav`));
const dataAt = wav.indexOf('data') + 8;
const speech = wav.subarray(dataAt);
const rate = 25000;
const first = clip.words.find((x) => x.word !== 'sil' && x.word !== 'sp');
const lead = Math.round((first.start - 0.01) * rate) * 2;
const pcm = Buffer.alloc(Math.max(lead + speech.length, 3 * rate * 2));
speech.copy(pcm, lead);
const page = await openAvatarPage({ character: process.env.CHARACTER ?? 'maria', port: 8795, debugPort: 9345 });
for (const mouth of ['visemes', 'learned']) {
  const r = await page.evaluate(`window.avatarTest.speakAndMeasure(${JSON.stringify({ pcmBase64: pcm.toString('base64'), sampleRate: rate, text, fps: 25, mouth, snapshots: picks.map((p) => p.t) })})`);
  picks.forEach((p, i) => {
    const shot = r.shots[p.t.toFixed(2)];
    if (shot) writeFileSync(path.join(outDir, `${mouth}-${i}.jpg`), Buffer.from(shot, 'base64'));
  });
}
page.close();
writeFileSync(path.join(outDir, 'labels.json'), JSON.stringify({ talker, clip: clipId, text, picks }));
console.log(picks.map((p) => `${p.word}/${p.ph}@${p.t}`).join(' '));
