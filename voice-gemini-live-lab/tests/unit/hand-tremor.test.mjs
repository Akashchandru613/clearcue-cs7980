// The hand tremor drawn over the Vidu video: its waveform stays in an older patient's action-tremor band
// (about 4.5-6 Hz), never exceeds its unit size, and is not a fixed sine (it wanders and breathes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tremorOffset } from '../../public/js/hand-tremor.js';

const FS = 200; // samples per second

function dominantHz(xs) {
  // the strongest frequency between 1 and 20 Hz (plain DFT; the signal is short)
  let best = [0, 0];
  for (let f = 1; f <= 20; f += 0.1) {
    let re = 0, im = 0;
    xs.forEach((x, i) => {
      re += x * Math.cos((2 * Math.PI * f * i) / FS);
      im -= x * Math.sin((2 * Math.PI * f * i) / FS);
    });
    const p = re * re + im * im;
    if (p > best[1]) best = [f, p];
  }
  return best[0];
}

test('the tremor shakes at about 5 Hz on both axes, wandering between 4.5 and 6 Hz, however long the page has been open', () => {
  // the clock is the page's uptime in live sessions: check well into a long session too
  for (const start of [0, 7, 23, 41, 600, 3600, 86400]) {
    const xs = [], ys = [];
    for (let i = 0; i < FS * 2; i++) {
      const [x, y] = tremorOffset(start + i / FS);
      xs.push(x);
      ys.push(y);
    }
    for (const [axis, s] of [['x', xs], ['y', ys]]) {
      const hz = dominantHz(s);
      assert.ok(hz >= 4.4 && hz <= 6.1, `${axis} at ${start} s: ${hz.toFixed(1)} Hz`);
    }
  }
});

test('the offset stays within its unit size, and its size breathes rather than staying fixed', () => {
  let max = 0;
  const peaks = [];
  for (let s = 0; s < 20; s++) {
    let peak = 0;
    for (let i = 0; i < FS; i++) {
      const [x, y] = tremorOffset(s + i / FS);
      peak = Math.max(peak, Math.abs(x), Math.abs(y));
    }
    peaks.push(peak);
    max = Math.max(max, peak);
  }
  assert.ok(max <= 1.0001, `max ${max}`);
  assert.ok(Math.min(...peaks) < 0.8 * Math.max(...peaks), 'the size varies from second to second');
});
