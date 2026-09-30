// The tired-voice stage: slower and lower by the set factor, duller above ~3.5 kHz, a little quieter; off is
// a pass-through; streaming in small chunks gives the same result as one block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TiredVoice } from '../../public/js/voice-fx.js';

const RATE = 24000;
const tone = (hz, s, amp = 8000) => Int16Array.from({ length: Math.round(RATE * s) }, (_, i) => Math.round(amp * Math.sin((2 * Math.PI * hz * i) / RATE)));
const rms = (x, from = 0) => Math.sqrt(x.slice(from).reduce((s, v) => s + v * v, 0) / (x.length - from));
function crossingsHz(x) {
  let n = 0;
  for (let i = 1; i < x.length; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) n++;
  return n / 2 / (x.length / RATE);
}
function run(fx, x, chunk = x.length) {
  const parts = [];
  for (let i = 0; i < x.length; i += chunk) parts.push(fx.push(x.subarray(i, i + chunk)));
  parts.push(fx.end());
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
}

test('strength 1: 0.93x speed, so 7% longer and the pitch ~1.3 semitones lower', () => {
  const out = run(new TiredVoice({ strength: 1 }), tone(200, 1));
  assert.ok(Math.abs(out.length / RATE - 1 / 0.93) < 0.01, `${(out.length / RATE).toFixed(3)} s`);
  const hz = crossingsHz(out.subarray(2400, out.length - 2400));
  assert.ok(Math.abs(hz - 186) < 2, `${hz.toFixed(1)} Hz`);
});

test('consonant-range sound is cut ~6 dB more than the voice itself; everything is ~2 dB quieter', () => {
  const low = run(new TiredVoice({ strength: 1 }), tone(200, 0.5));
  const high = run(new TiredVoice({ strength: 1 }), tone(6000, 0.5));
  const dbLow = 20 * Math.log10(rms(low, 1200) / rms(tone(200, 0.5)));
  const dbHigh = 20 * Math.log10(rms(high, 1200) / rms(tone(6000, 0.5)));
  assert.ok(dbLow < -1.5 && dbLow > -2.8, `voice ${dbLow.toFixed(1)} dB`);
  assert.ok(dbHigh - dbLow < -4.5, `"s"-range ${dbHigh.toFixed(1)} dB vs voice ${dbLow.toFixed(1)} dB`);
});

test('streamed in Gemini-sized chunks it matches one block; strength 0 passes the audio through', () => {
  const x = tone(180, 0.6);
  const whole = run(new TiredVoice({ strength: 1 }), x);
  const chunked = run(new TiredVoice({ strength: 1 }), x, 3840); // 160 ms chunks
  assert.equal(chunked.length, whole.length);
  let maxDiff = 0;
  for (let i = 0; i < whole.length; i++) maxDiff = Math.max(maxDiff, Math.abs(whole[i] - chunked[i]));
  assert.ok(maxDiff <= 1, `max difference ${maxDiff}`);
  assert.deepEqual(Array.from(run(new TiredVoice({ strength: 0 }), x)), Array.from(x));
});
