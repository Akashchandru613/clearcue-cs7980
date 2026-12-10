// DroneDetector: Gemini's broken voice (a steady hum) is cut after 2.5 s; a hiss (a struggle "sss" or a
// breath, realistic for the patient) plays on and is cut only past 6 s; real speech is never cut.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DroneDetector, HissTrimmer } from '../../public/js/audio-io.js';

const RATE = 24000;
let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
const tone = (s, hz = 245, amp = 8000) => Int16Array.from({ length: Math.round(RATE * s) }, (_, i) => Math.round(amp * Math.sin((2 * Math.PI * hz * i) / RATE)));
// a buzzy "aaah": a 210 Hz sawtooth, rich in harmonics, like a held vowel
const vowel = (s) => Int16Array.from({ length: Math.round(RATE * s) }, (_, i) => Math.round(6000 * (((i * 210) / RATE) % 1 - 0.5) * 2));
const hiss = (s, amp = 3000) => Int16Array.from({ length: Math.round(RATE * s) }, () => Math.round(amp * rand()));
// breath: noise through a gentle low-pass (most energy under ~3 kHz)
const breath = (s) => {
  let y = 0;
  return Int16Array.from({ length: Math.round(RATE * s) }, () => Math.round((y = 0.6 * y + 0.4 * 4000 * rand())));
};
/** Feed in 160 ms chunks like Gemini; returns the second at which it fired, or null. */
function firesAt(samples) {
  const d = new DroneDetector({ sampleRate: RATE });
  const step = Math.round(RATE * 0.16);
  for (let off = 0; off < samples.length; off += step) if (d.push(samples.subarray(off, off + step))) return { at: (off + step) / RATE, kind: d.kind };
  return null;
}
const join = (...parts) => {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
};
const wav = (f) => {
  const b = readFileSync(f);
  return new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + b.length - ((b.length - 44) % 2)));
};

test("Gemini's broken voice (a steady 245 Hz hum, or a held buzzy vowel) is cut after about 2.5 s", () => {
  const t = firesAt(tone(5));
  assert.equal(t.kind, 'tone');
  assert.ok(t.at >= 2.5 && t.at <= 2.8, `fired at ${t.at}`);
  assert.equal(firesAt(tone(5, 330)).kind, 'tone');
  assert.equal(firesAt(vowel(5)).kind, 'tone');
});

test('a hiss or a breath is let through for up to 6 s, then cut as a hiss', () => {
  assert.equal(firesAt(hiss(5.5)), null, 'a 5.5 s hiss plays');
  assert.equal(firesAt(breath(5.5)), null, 'a 5.5 s breath plays');
  const h = firesAt(hiss(9));
  assert.equal(h.kind, 'hiss');
  assert.ok(h.at >= 6 && h.at <= 6.3, `fired at ${h.at}`);
});

test('a struggle hiss followed by the word is never cut', () => {
  const words = wav(new URL('../../public/test-assets/lipsync/maria.wav', import.meta.url));
  assert.equal(firesAt(join(hiss(3), words)), null);
  assert.equal(firesAt(join(breath(4), words)), null);
});

test('real Gemini replies are never cut', () => {
  for (const f of ['maria', 'ben']) assert.equal(firesAt(wav(new URL(`../../public/test-assets/lipsync/${f}.wav`, import.meta.url))), null, f);
});

test('a hum that starts after a hiss is still cut as a tone', () => {
  const t = firesAt(join(hiss(2), tone(5)));
  assert.equal(t?.kind, 'tone');
});

/** Run audio through the trimmer in 160 ms chunks like Gemini sends it. */
function trim(samples) {
  const t = new HissTrimmer({ sampleRate: RATE });
  const parts = [];
  for (let off = 0; off < samples.length; off += 3840) parts.push(t.push(samples.subarray(off, off + 3840)));
  parts.push(t.end());
  return join(...parts);
}

test('HissTrimmer: a long hiss is shortened to 1.2 s and the word after it is kept, intact', () => {
  const words = wav(new URL('../../public/test-assets/lipsync/maria.wav', import.meta.url));
  const words2 = words.subarray(0, words.length - (words.length % 480));
  // (a voiced "th-" between: the recording itself starts with a breath, which would join the hiss before it)
  const out = trim(join(hiss(5), vowel(0.3), words2));
  assert.ok(Math.abs(out.length / RATE - (1.2 + 0.3 + words2.length / RATE)) < 0.03, `${out.length / RATE} s`);
  // the word comes out sample for sample (after the 5 ms fade-in)
  const start = out.length - words2.length;
  for (let i = 200; i < words2.length; i += 997) assert.equal(out[start + i], words2[i]);
});

test('HissTrimmer: "th... three" style, two long hisses with a word between, both shortened', () => {
  const v = vowel(0.6);
  const out = trim(join(hiss(4.7), v, new Int16Array(RATE * 1.2), hiss(5.3), v));
  assert.ok(Math.abs(out.length / RATE - (1.2 + 0.6 + 1.2 + 1.2 + 0.6)) < 0.05, `${out.length / RATE} s`);
});

test('HissTrimmer: real speech and short hisses pass untouched', () => {
  for (const f of ['maria', 'ben']) {
    const x = wav(new URL(`../../public/test-assets/lipsync/${f}.wav`, import.meta.url));
    const y = trim(x);
    assert.ok(x.length - y.length < 480, f); // at most the last partial frame
  }
  const short = join(hiss(1.0), vowel(0.5));
  assert.equal(trim(short).length, short.length);
});

test('HissTrimmer: a hum is not trimmed (that is the DroneDetector\'s job)', () => {
  const x = tone(4);
  assert.equal(trim(x).length, x.length);
});
