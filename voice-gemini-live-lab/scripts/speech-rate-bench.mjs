// How well speech-rate.js measures speaking rate (syllables per second of speech).
//   1. GRID corpus (real speakers): truth = the sentence's syllables / the length of its words in the
//      forced alignment (.cache/grid.nosync/clips/<speaker>/*.align, units of 1/25000 s).
//   2. macOS voices time-stretched to exact speeds (100–260 words per minute): truth = the passage's known
//      syllables / its voiced time (pauses over 120 ms left out), scaled by the stretch.
// Also reports how often the pace prompt (PaceCoach) fires at each speed: its false alarms and misses.
//
//   node scripts/speech-rate-bench.mjs [--threshold=5] [--sweep]
//   --sweep: also tries other windows and holds for the pace prompt, on the same voices and on GRID speakers
//            read one after another (real speech at their own pace), to see how much the choice matters.
import { readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureRate, SpeechRateMeter, PaceCoach } from '../public/js/speech-rate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const THRESHOLD = Number(args.threshold ?? 4.6);

function readWav(file) {
  const b = readFileSync(file);
  let off = 12;
  let fmt = null;
  while (off + 8 <= b.length) {
    const id = b.toString('latin1', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { channels: b.readUInt16LE(off + 10), rate: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
    if (id === 'data') {
      const n = Math.floor(size / 2 / fmt.channels);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = b.readInt16LE(off + 8 + i * 2 * fmt.channels) / 32768;
      return { samples: out, rate: fmt.rate };
    }
    off += 8 + size + (size & 1);
  }
  throw new Error(`no data in ${file}`);
}

function to16k({ samples, rate }) {
  if (rate === 16000) return samples;
  const n = Math.floor((samples.length * 16000) / rate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (i * rate) / 16000;
    const j = Math.floor(t);
    const f = t - j;
    out[i] = (samples[j] ?? 0) * (1 - f) + (samples[j + 1] ?? samples[j] ?? 0) * f;
  }
  return out;
}

const stats = (pairs) => {
  const n = pairs.length;
  const err = pairs.map(([t, e]) => e - t);
  const mae = err.reduce((s, x) => s + Math.abs(x), 0) / n;
  const bias = err.reduce((s, x) => s + x, 0) / n;
  const mt = pairs.reduce((s, [t]) => s + t, 0) / n;
  const me = pairs.reduce((s, [, e]) => s + e, 0) / n;
  const cov = pairs.reduce((s, [t, e]) => s + (t - mt) * (e - me), 0);
  const vt = pairs.reduce((s, [t]) => s + (t - mt) ** 2, 0);
  const ve = pairs.reduce((s, [, e]) => s + (e - me) ** 2, 0);
  const mape = pairs.reduce((s, [t, e]) => s + Math.abs(e - t) / t, 0) / n;
  return { n, meanTrue: mt.toFixed(2), meanEst: me.toFixed(2), mae: mae.toFixed(2), bias: bias.toFixed(2), mape: `${(mape * 100).toFixed(0)}%`, r: (cov / Math.sqrt(vt * ve)).toFixed(2) };
};

// ---- 1. GRID ---------------------------------------------------------------------------------------------------
const TWO = new Set(['zero', 'seven', 'again']);
const gridDir = path.join(ROOT, '.cache/grid.nosync/clips');
const grid = [];
if (existsSync(gridDir)) {
  for (const spk of readdirSync(gridDir)) {
    for (const f of readdirSync(path.join(gridDir, spk)).filter((x) => x.endsWith('.align'))) {
      const wav = path.join(gridDir, spk, f.replace('.align', '.wav'));
      if (!existsSync(wav)) continue;
      const words = readFileSync(path.join(gridDir, spk, f), 'utf8').trim().split('\n').map((l) => l.split(' ')).filter(([, , w]) => w !== 'sil' && w !== 'sp');
      const syl = words.reduce((s, [, , w]) => s + (TWO.has(w) ? 2 : 1), 0);
      const secs = words.reduce((s, [a, b]) => s + (Number(b) - Number(a)) / 25000, 0);
      const est = measureRate(to16k(readWav(wav)), { minSpeechSeconds: 0 });
      grid.push({ spk, truth: syl / secs, est: est.rate, estSyl: est.syllables, syl });
    }
  }
  console.log('GRID (real speakers):', stats(grid.filter((g) => g.est).map((g) => [g.truth, g.est])));
  console.log('  syllables counted vs true, mean abs:', (grid.reduce((s, g) => s + Math.abs(g.estSyl - g.syl), 0) / grid.length).toFixed(2), 'of', (grid.reduce((s, g) => s + g.syl, 0) / grid.length).toFixed(1));
  for (const spk of [...new Set(grid.map((g) => g.spk))]) console.log(`  ${spk}:`, stats(grid.filter((g) => g.spk === spk && g.est).map((g) => [g.truth, g.est])));
}

// ---- 2. macOS voices at exact speeds -----------------------------------------------------------------------------
// macOS voices will not go below ~160 words per minute, so each voice speaks the passage at its own pace and is
// time-stretched (pitch kept) to each target speed: the truth scales exactly with the stretch.
const PASSAGE = 'Hi Maria, nice to see you today. Can you tell me what you had for breakfast this morning? Take your time, there is no rush at all. When it rains, you use an umbrella to stay dry.';
const PASSAGE_SYL = 10 + 13 + 9 + 12;
const PASSAGE_WORDS = PASSAGE.split(/\s+/).length;
const VOICES = ['Samantha', 'Daniel', 'Karen', 'Moira', 'Fred', 'Kathy', 'Ralph'];
const WPM = [100, 130, 160, 190, 220, 260];
const dir = path.join(tmpdir(), 'vll-rate-bench2');
mkdirSync(dir, { recursive: true });
const { timeStretch } = await import('./lib/time-stretch.mjs');

/** Voiced time: 10 ms frames within 35 dB of the loudest, gaps under 120 ms bridged. */
function voicedSeconds(s) {
  const db = [];
  for (let i = 0; i + 160 <= s.length; i += 160) {
    let e = 0;
    for (let j = i; j < i + 160; j++) e += s[j] * s[j];
    db.push(10 * Math.log10(e / 160 + 1e-12));
  }
  const top = Math.max(...db);
  const on = db.map((d) => d > top - 35);
  let frames = 0;
  let gap = 0;
  let started = false;
  for (const x of on) {
    if (x) {
      if (started && gap > 0 && gap <= 12) frames += gap;
      frames++;
      started = true;
      gap = 0;
    } else if (started) gap++;
  }
  return frames / 100;
}
/** Speaking time from the first to the last sound (for words per minute, pauses included). */
function spokenSeconds(s) {
  let a = 0;
  let b = s.length - 1;
  while (a < s.length && Math.abs(s[a]) < 0.01) a++;
  while (b > a && Math.abs(s[b]) < 0.01) b--;
  return (b - a) / 16000;
}

const tts = [];
for (const v of VOICES) {
  const aiff = path.join(dir, `${v}.aiff`);
  const wavFile = path.join(dir, `${v}.wav`);
  if (!existsSync(wavFile)) {
    try {
      execFileSync('say', ['-v', v, '-o', aiff, PASSAGE]);
      execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wavFile]);
    } catch {
      continue;
    }
  }
  const base = readWav(wavFile).samples;
  const baseWpm = (PASSAGE_WORDS / spokenSeconds(base)) * 60;
  const baseTruth = PASSAGE_SYL / voicedSeconds(base);
  for (const wpm of WPM) {
    const factor = baseWpm / wpm;
    const s = Math.abs(factor - 1) < 0.01 ? base : timeStretch(base, factor);
    const truth = baseTruth / factor;
    const m = new SpeechRateMeter();
    const coach = new PaceCoach({ threshold: THRESHOLD });
    let fired = false;
    let maxRate = 0;
    for (let i = 0; i < s.length; i += 640) {
      const chunk = s.subarray(i, i + 640);
      m.push(chunk);
      if (coach.push(chunk)) fired = true;
      if (coach.rate != null) maxRate = Math.max(maxRate, coach.rate);
    }
    tts.push({ v, wpm, baseWpm, truth, est: m.summary().rate, fired, maxRate, samples: args.sweep ? s : null });
  }
}
console.log('\nmacOS voices at exact speeds:', stats(tts.map((t) => [t.truth, t.est])));
console.log(`  voices' own speed: ${[...new Set(tts.map((t) => `${t.v} ${Math.round(t.baseWpm)}`))].join(', ')} words/min`);
console.log('  speed     true syl/s   measured   5 s window max   pace prompt at ≥', THRESHOLD);
for (const wpm of WPM) {
  const rows = tts.filter((t) => t.wpm === wpm);
  const avg = (k) => (rows.reduce((s, r) => s + r[k], 0) / rows.length).toFixed(2);
  console.log(`  ${String(wpm).padStart(3)} wpm     ${avg('truth').padStart(6)}       ${avg('est').padStart(6)}        ${avg('maxRate').padStart(6)}        ${rows.filter((r) => r.fired).length}/${rows.length} voices`);
}

// ---- 3. other windows and holds for the pace prompt (--sweep) -----------------------------------------------------
if (args.sweep) {
  /** Run a PaceCoach over a recording: when it first fires (seconds of audio) and how many times. */
  const runCoach = (samples, opts) => {
    const coach = new PaceCoach({ threshold: THRESHOLD, ...opts });
    let first = null;
    let count = 0;
    for (let i = 0; i < samples.length; i += 640) {
      if (coach.push(samples.subarray(i, i + 640))) {
        count++;
        if (first == null) first = (i + 640) / 16000;
      }
    }
    return { first, count };
  };
  // GRID: each speaker's sentences read one after another, as one long turn at their own natural pace
  const gridStreams = [];
  if (existsSync(gridDir)) {
    for (const spk of readdirSync(gridDir)) {
      const wavs = readdirSync(path.join(gridDir, spk)).filter((x) => x.endsWith('.wav')).sort();
      const parts = wavs.map((f) => to16k(readWav(path.join(gridDir, spk, f))));
      const total = parts.reduce((n, p) => n + p.length, 0);
      const joined = new Float32Array(total);
      let o = 0;
      for (const p of parts) { joined.set(p, o); o += p.length; }
      const own = grid.filter((g) => g.spk === spk && g.est);
      gridStreams.push({ spk, samples: joined, minutes: total / 16000 / 60, truth: own.reduce((a, g) => a + g.truth, 0) / own.length });
    }
  }
  const windows = [3, 4, 5, 6, 8];
  const holds = [0, 0.5, 1];
  console.log(`\npace prompt at >= ${THRESHOLD} syl/s with other windows and holds (gap 20 s):`);
  console.log('  window  hold   prompted at 100/130/160 wpm   190 wpm   220 wpm   260 wpm   first prompt at 220/260 wpm (s, median)   GRID speakers prompted / prompts per minute');
  for (const windowSeconds of windows) {
    for (const sustainSeconds of holds) {
      const opts = { windowSeconds, sustainSeconds };
      const res = tts.map((t) => ({ ...t, ...runCoach(t.samples, opts) }));
      const at = (w) => res.filter((r) => r.wpm === w);
      const fired = (rows) => `${rows.filter((r) => r.first != null).length}/${rows.length}`;
      const slow = res.filter((r) => r.wpm <= 160);
      const firsts = res.filter((r) => r.wpm >= 220 && r.first != null).map((r) => r.first).sort((a, b) => a - b);
      const median = firsts.length ? firsts[Math.floor(firsts.length / 2)].toFixed(1) : '-';
      const g = gridStreams.map((st) => ({ ...st, ...runCoach(st.samples, opts) }));
      const gPrompted = g.filter((x) => x.count > 0).length;
      const gPerMin = g.reduce((a, x) => a + x.count, 0) / g.reduce((a, x) => a + x.minutes, 0);
      console.log(`  ${String(windowSeconds).padStart(4)} s  ${sustainSeconds.toFixed(1)} s   ${fired(slow).padStart(14)}               ${fired(at(190)).padStart(5)}     ${fired(at(220)).padStart(5)}     ${fired(at(260)).padStart(5)}     ${median.padStart(10)}                                ${gPrompted}/${g.length} · ${gPerMin.toFixed(2)}`);
    }
  }
  console.log('\n  gap between prompts (5 s window, 0.5 s hold): prompts per minute on the GRID speakers and on the 260 wpm voices');
  const fast = tts.filter((t) => t.wpm === 260);
  for (const cooldownSeconds of [0, 5, 10, 20, 30]) {
    const opts = { windowSeconds: 5, sustainSeconds: 0.5, cooldownSeconds };
    const g = gridStreams.map((st) => runCoach(st.samples, opts));
    const gPerMin = g.reduce((a, x) => a + x.count, 0) / gridStreams.reduce((a, x) => a + x.minutes, 0);
    const f = fast.map((t) => runCoach(t.samples, opts));
    const fPerMin = f.reduce((a, x) => a + x.count, 0) / (fast.reduce((a, t) => a + t.samples.length, 0) / 16000 / 60);
    console.log(`  ${String(cooldownSeconds).padStart(4)} s gap   GRID ${gPerMin.toFixed(1)} per minute   260 wpm voices ${fPerMin.toFixed(1)} per minute`);
  }
  if (gridStreams.length) console.log(`  GRID speakers: ${gridStreams.map((st) => `${st.spk} ${st.truth.toFixed(1)} syl/s, ${st.minutes.toFixed(1)} min`).join('; ')}`);
}
