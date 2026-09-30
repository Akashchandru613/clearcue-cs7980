// Voice bench, step 2: the recorded replies as Gemini sent them and through the tired-voice stage
// (voice-fx.js) at strengths 1 and 1.5. Measured: length, median pitch (autocorrelation), and crispness
// (share of energy above 3.5 kHz). Listened: an audio-only SLP-style listener (gemini-3.8-flash) rates every
// clip blind (neutral names, shuffled, one clip per request) for tiredness, naturalness, clarity and whether
// it sounds processed, twice each.
//   node scripts/voice-bench/evaluate.mjs [maria]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TiredVoice } from '../../public/js/voice-fx.js';
import { loadEnv, vertexGenerate } from '../vidu-bench/lib.mjs';
import { wav } from './wav.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, '.cache', 'voice-bench');
const who = process.argv[2] ?? 'maria';
const RATE = 24000;
const index = JSON.parse(await readFile(path.join(OUT, `${who}-index.json`), 'utf8'));

const readWav = async (f) => {
  const b = await readFile(f);
  const at = b.indexOf('data');
  const pcm = b.subarray(at + 8, at + 8 + b.readUInt32LE(at + 4));
  return new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
};
function applyFx(x, strength) {
  if (!strength) return x;
  const fx = new TiredVoice({ strength });
  const a = [];
  for (let i = 0; i < x.length; i += 3840) a.push(fx.push(x.subarray(i, i + 3840)));
  a.push(fx.end());
  const out = new Int16Array(a.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of a) (out.set(p, o), (o += p.length));
  return out;
}
function medianF0(x) {
  const f0 = [];
  for (let s = 0; s + 1024 < x.length; s += 240) {
    let e = 0;
    for (let i = 0; i < 1024; i++) e += (x[s + i] / 32768) ** 2;
    if (Math.sqrt(e / 1024) < 0.02) continue;
    let best = 0, lag0 = 0;
    for (let lag = 60; lag <= 343; lag++) {
      let r = 0;
      for (let i = 0; i < 1024 - lag; i++) r += x[s + i] * x[s + i + lag];
      if (r > best) [best, lag0] = [r, lag];
    }
    let r0 = 0;
    for (let i = 0; i < 1024; i++) r0 += x[s + i] * x[s + i];
    if (best / r0 > 0.45) f0.push(RATE / lag0);
  }
  f0.sort((a, b) => a - b);
  return f0.length ? Math.round(f0[Math.floor(f0.length / 2)]) : null;
}
function highShare(x) {
  // energy above ~3.5 kHz: a 2-pole high-pass (RBJ, Q 0.707)
  const w0 = (2 * Math.PI * 3500) / RATE, al = Math.sin(w0) / Math.SQRT2, c = Math.cos(w0), a0 = 1 + al;
  const [b0, b1, b2, a1, a2] = [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, (-2 * c) / a0, (1 - al) / a0];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, hi = 0, all = 0;
  for (const v of x) {
    const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, v, y1, y];
    hi += y * y;
    all += v * v;
  }
  return all ? +(100 * hi / all).toFixed(2) : null;
}

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    tiredness: { type: 'INTEGER', description: '1 = energetic and lively; 7 = exhausted, drained, very low energy' },
    naturalness: { type: 'INTEGER', description: '1 = clearly artificial (synthetic, processed, robotic); 7 = sounds like a real person recorded normally' },
    clarity: { type: 'INTEGER', description: '1 = the words cannot be made out; 7 = every word is easy to understand (aphasic errors aside)' },
    processed: { type: 'BOOLEAN', description: 'Does the audio sound slowed down, pitch-shifted, filtered or otherwise processed?' },
    notes: { type: 'STRING' },
  },
  required: ['tiredness', 'naturalness', 'clarity', 'processed', 'notes'],
};
const PROMPT = 'You are a speech-language pathologist listening to one short recording of an older woman who has aphasia after a stroke (her broken, effortful words are expected). Judge only how her VOICE sounds: how tired and low in energy she sounds, how natural the recording sounds as a real human voice, and how clear the words are. Rate strictly.';

const env = await loadEnv();
await mkdir(path.join(OUT, 'processed'), { recursive: true });
const clips = [];
for (const item of index) {
  const x = await readWav(path.join(OUT, item.file));
  for (const strength of [0, 1, 1.5]) {
    const y = applyFx(x, strength);
    const name = `${item.file.replace('.wav', '')}-s${strength}.wav`;
    await writeFile(path.join(OUT, 'processed', name), wav(Buffer.from(y.buffer, y.byteOffset, y.byteLength)));
    clips.push({ name, item: item.file, strength, seconds: +(y.length / RATE).toFixed(2), f0: medianF0(y), highPct: highShare(y), ratings: [] });
  }
}
// shuffled, neutral labels: the listener never learns which version it hears
const order = clips.map((c, i) => [Math.sin(i * 12.9898) * 43758.5453 % 1, c]).sort((a, b) => a[0] - b[0]).map(([, c]) => c);
// each rating takes a minute or two: six at a time
const jobs = [1, 2].flatMap((pass) => order.map((c) => ({ pass, c })));
async function rate({ pass, c }) {
  const audio = (await readFile(path.join(OUT, 'processed', c.name))).toString('base64');
  try {
    const text = await vertexGenerate(env, 'gemini-3.8-flash', {
      contents: [{ role: 'user', parts: [{ text: PROMPT }, { inlineData: { mimeType: 'audio/wav', data: audio } }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.4 },
    }, 240000);
    c.ratings.push(JSON.parse(text));
    console.log(`pass ${pass} ${c.name}: tired ${c.ratings.at(-1).tiredness}, natural ${c.ratings.at(-1).naturalness}, clear ${c.ratings.at(-1).clarity}`);
  } catch (err) {
    c.ratings.push({ error: err.message });
    console.log(`pass ${pass} ${c.name}: failed (${err.message})`);
  }
}
const queue = [...jobs];
await Promise.all(Array.from({ length: 6 }, async () => {
  while (queue.length) await rate(queue.shift());
}));
await writeFile(path.join(OUT, `${who}-evaluation.json`), JSON.stringify(clips, null, 2));
const mean = (xs) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : null);
for (const strength of [0, 1, 1.5]) {
  const cs = clips.filter((c) => c.strength === strength);
  const r = cs.flatMap((c) => c.ratings).filter((x) => !x.error);
  console.log(`strength ${strength}: length ${mean(cs.map((c) => c.seconds))} s, F0 ${mean(cs.map((c) => c.f0).filter(Boolean))} Hz, energy >3.5 kHz ${mean(cs.map((c) => c.highPct))}% | listener (n=${r.length}): tired ${mean(r.map((x) => x.tiredness))}, natural ${mean(r.map((x) => x.naturalness))}, clear ${mean(r.map((x) => x.clarity))}, heard as processed ${r.filter((x) => x.processed).length}/${r.length}`);
}
