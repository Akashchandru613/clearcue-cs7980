// Renders the 3D patient saying GRID sentences (their audio and transcript, through
// the real lip-sync pipeline) and measures its face with MediaPipe, frame by frame,
// so it can be compared with the human speakers in the same clips.
//
//   node scripts/avatar-measure.mjs <out-dir> [--per-talker=10] [--character=maria] [--mouth=learned|visemes]
//
// Writes <out-dir>/<talker>/<id>.json in the same format as scripts/face-measure.mjs.
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAvatarPage } from './avatar-page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [outDir, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split('=')));
const perTalker = Number(opt['per-talker'] ?? 10);
const character = opt.character ?? 'maria';
if (!outDir) {
  console.error('usage: node scripts/avatar-measure.mjs <out-dir> [--per-talker=10] [--character=maria]');
  process.exit(2);
}

// GRID letters are spoken as letter names; spell them so the transcript gives those sounds
const LETTER_WORDS = { a: 'ay', b: 'bee', c: 'see', d: 'dee', e: 'ee', f: 'eff', g: 'jee', h: 'aitch', i: 'eye', j: 'jay', k: 'kay', l: 'el', m: 'em', n: 'en', o: 'oh', p: 'pee', q: 'cue', r: 'ar', s: 'ess', t: 'tee', u: 'you', v: 'vee', x: 'ex', y: 'why', z: 'zed' };
function gridText(alignFile) {
  return readFileSync(alignFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[2])
    .filter((w) => w !== 'sil' && w !== 'sp')
    .map((w) => (w.length === 1 ? LETTER_WORDS[w] : w))
    .join(' ');
}
function wavPcm(file) {
  const b = readFileSync(file);
  let off = 12;
  let rate = 0;
  while (off < b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') rate = b.readUInt32LE(off + 12);
    if (id === 'data') return { pcm: b.subarray(off + 8, off + 8 + size), rate };
    off += 8 + size + (size & 1);
  }
  throw new Error(`no data in ${file}`);
}

const page = await openAvatarPage({ character });
const { evaluate } = page;

const clipRoot = path.join(ROOT, '.cache/grid.nosync/clips');
const t0 = Date.now();
let done = 0;
for (const talker of readdirSync(clipRoot).sort()) {
  const ids = readdirSync(path.join(clipRoot, talker)).filter((f) => f.endsWith('.align')).map((f) => f.slice(0, -6)).sort().slice(0, perTalker);
  for (const clip of ids) {
    const outFile = path.join(outDir, talker, `${clip}.json`);
    if (existsSync(outFile)) continue;
    const { pcm: speech, rate } = wavPcm(path.join(clipRoot, talker, `${clip}.wav`));
    const alignFile = path.join(clipRoot, talker, `${clip}.align`);
    const text = gridText(alignFile);
    // GRID audio is trimmed to the speech (see gridAudioOffset in tests/lipsync/grid.mjs): put it back on the 3 s video timeline
    const firstWord = readFileSync(alignFile, 'utf8').trim().split('\n').map((l) => l.trim().split(/\s+/)).find(([, , w]) => w !== 'sil' && w !== 'sp');
    const lead = Math.round((Number(firstWord[0]) / 25000 - 0.01) * rate) * 2;
    const total = Math.max(lead + speech.length, Math.round(3 * rate) * 2);
    const pcm = Buffer.alloc(total);
    speech.copy(pcm, lead);
    const args = JSON.stringify({ pcmBase64: pcm.toString('base64'), sampleRate: rate, text, fps: 25, mouth: opt.mouth ?? 'learned' });
    const t1 = Date.now();
    const result = await evaluate(`window.avatarTest.speakAndMeasure(${args})`);
    if (process.env.VERBOSE) console.log(talker, clip, `${Date.now() - t1} ms`, JSON.stringify(result.ms));
    mkdirSync(path.dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify({ ...result, text }));
    done++;
  }
}
console.log(`measured ${done} clips in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
page.close();
