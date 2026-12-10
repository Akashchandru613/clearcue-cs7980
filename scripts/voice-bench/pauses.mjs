// Voice bench: what the speech pacer does to the pauses of real replies. Each saved reply (the model's own audio,
// recorded before any pacing by record.mjs) is passed through SpeechPacer with the patients' setting and with others,
// many times each (the factor is random), and the silent pauses of the result are measured the way pause studies do:
// silence between two stretches of speech, at least MIN_PAUSE long. Lets the pacer's numbers be compared with pause
// lengths reported for people with aphasia and for healthy speakers.
//   node scripts/voice-bench/pauses.mjs [maria] [--min=0.15,0.25] [--runs=200]
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SpeechPacer } from '../../speech-pacing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(ROOT, '.cache', 'voice-bench');
const argv = process.argv.slice(2);
const who = argv.find((a) => !a.startsWith('--')) ?? 'maria';
const opt = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')));
const MINS = (opt.min ?? '0.15,0.25').split(',').map(Number);
const RUNS = Number(opt.runs ?? 200);
const RATE = 24000;
const FRAME = 240; // 10 ms, as in the pacer
const QUIET = 10 ** (-42 / 20); // the pacer's own quiet level

/** PCM16 bytes of a 24 kHz mono WAV */
function pcmOf(file) {
  const b = readFileSync(file);
  let off = 12;
  while (off + 8 <= b.length) {
    const id = b.toString('latin1', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'data') return b.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size & 1);
  }
  throw new Error(`no data in ${file}`);
}

/** silent pauses between speech (leading and trailing silence left out), in seconds */
function pauses(pcm, min) {
  const quiet = [];
  for (let i = 0; i + FRAME * 2 <= pcm.length; i += FRAME * 2) quiet.push(SpeechPacer.level(pcm.subarray(i, i + FRAME * 2)) < QUIET);
  const first = quiet.indexOf(false);
  const last = quiet.lastIndexOf(false);
  const out = [];
  let run = 0;
  for (let i = first; i <= last; i++) {
    if (quiet[i]) run++;
    else { if (run * 0.01 >= min) out.push(run * 0.01); run = 0; }
  }
  return out;
}

/** a reply through the pacer, fed in 100 ms chunks like the relay */
function paced(pcm, setting, random) {
  const p = new SpeechPacer({ ...setting, random });
  const parts = [];
  for (let i = 0; i < pcm.length; i += 4800) parts.push(p.push(pcm.subarray(i, Math.min(pcm.length, i + 4800))));
  parts.push(p.end());
  return Buffer.concat(parts);
}

// a small seeded generator, so a run can be repeated exactly
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.startsWith(`${who}-`) && /^.+-\d+\.wav$/.test(f)).sort() : [];
if (!files.length) { console.log(`no saved replies for ${who} in ${DIR} (record them with record.mjs)`); process.exit(0); }
const replies = files.map((f) => ({ f, pcm: pcmOf(path.join(DIR, f)) }));

const SETTINGS = [
  ['no pacing', null],
  ['patients: x1.6-2.6, at most 2.2 s', { stretch: [1.6, 2.6], maxPauseS: 2.2 }],
  ['general default: x1.8-3.2, at most 2.6 s', { stretch: [1.8, 3.2], maxPauseS: 2.6 }],
  ['x1.2-1.8, at most 2.2 s', { stretch: [1.2, 1.8], maxPauseS: 2.2 }],
  ['x2.6-3.6, at most 3 s', { stretch: [2.6, 3.6], maxPauseS: 3 }],
];
const fmt = (v) => v.toFixed(2);
const quant = (v, q) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

console.log(`${replies.length} saved replies of ${who} (${replies.map((r) => r.f).join(', ')}), ${RUNS} runs of each random setting`);
for (const min of MINS) {
  console.log(`\nsilent pauses of at least ${min} s inside a reply`);
  console.log('  setting                                      pauses/reply   mean    median   90th pct   longest   share > 1 s   share > 2 s');
  for (const [name, setting] of SETTINGS) {
    const all = [];
    let count = 0;
    const runs = setting ? RUNS : 1;
    for (let r = 0; r < runs; r++) {
      const random = rng(1000 + r);
      for (const { pcm } of replies) {
        const ps = pauses(setting ? paced(pcm, setting, random) : pcm, min);
        all.push(...ps);
        count++;
      }
    }
    const mean = all.reduce((a, x) => a + x, 0) / all.length;
    const share = (t) => `${((all.filter((x) => x > t).length / all.length) * 100).toFixed(0)}%`;
    console.log(`  ${name.padEnd(45)}${(all.length / count).toFixed(1).padStart(8)}     ${fmt(mean)}    ${fmt(quant(all, 0.5))}     ${fmt(quant(all, 0.9))}      ${fmt(Math.max(...all))}      ${share(1).padStart(6)}        ${share(2).padStart(6)}`);
  }
}
const longest = replies.map(({ pcm }) => Math.max(0, ...pauses(pcm, 0.15)));
console.log(`\nlongest pause per reply, no pacing: ${longest.map(fmt).join(', ')} s`);
