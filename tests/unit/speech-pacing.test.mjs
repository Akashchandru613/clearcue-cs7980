// Patient speech pacing: pauses inside a reply grow, the speech itself is untouched, the end of a reply is not delayed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpeechPacer } from '../../speech-pacing.js';
import { LiveAvatarBridge } from '../../liveavatar.js';

const RATE = 24000;
const tone = (ms, amp = 8000) => { const n = Math.round((RATE * ms) / 1000), b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin((2 * Math.PI * 180 * i) / RATE)), i * 2); return b; };
const quiet = (ms) => tone(ms, 3); // about -80 dBFS: room tone
const seconds = (b) => b.length / 2 / RATE;
const loud = (b) => { let n = 0; for (let i = 0; i < b.length; i += 480) if (SpeechPacer.level(b.subarray(i, i + 480)) > 0.01) n++; return n * 0.01; };
const run = (pacer, parts) => Buffer.concat([...parts.map((p) => pacer.push(p)), pacer.end()]);

test('a pause between words grows by the factor, the words do not change', () => {
  const pacer = new SpeechPacer({ stretch: [2, 2], random: () => 0.5 });
  const out = run(pacer, [tone(500), quiet(400), tone(500)]);
  assert.equal(seconds(out).toFixed(2), (0.5 + 0.8 + 0.5).toFixed(2));   // 400 ms -> 800 ms
  assert.equal(loud(out).toFixed(2), '1.00');                             // 1 s of speech, as before
  assert.deepEqual(out.subarray(0, tone(500).length), tone(500));        // the first word is passed as it was
});

test('no pause grows beyond maxPauseS, and short gaps inside speech are left alone', () => {
  const pacer = new SpeechPacer({ stretch: [3, 3], maxPauseS: 1.0, random: () => 0 });
  assert.equal(seconds(run(pacer, [tone(300), quiet(600), tone(300)])).toFixed(2), (0.3 + 1.0 + 0.3).toFixed(2));
  assert.equal(seconds(run(pacer, [tone(300), quiet(100), tone(300)])).toFixed(2), '0.70');   // 100 ms: a stop, not a pause
});

test('a pause already longer than maxPauseS passes unchanged (24 Nov: a 2.5 s pause with the 2.2 s maximum stopped the server)', () => {
  const pacer = new SpeechPacer({ stretch: [1.4, 2.2], maxPauseS: 2.2, random: () => 0.5 });
  const parts = [tone(300), quiet(2510), tone(300)];
  const out = run(pacer, parts);
  assert.equal(seconds(out).toFixed(2), (0.3 + 2.51 + 0.3).toFixed(2));
  assert.deepEqual(out, Buffer.concat(parts));
  assert.equal(pacer.addedS, 0);
});

test('the quiet before the first word and after the last word is not stretched', () => {
  const pacer = new SpeechPacer({ stretch: [2, 2], random: () => 0 });
  assert.equal(seconds(run(pacer, [quiet(300), tone(400), quiet(500)])).toFixed(2), '1.20');
});

test('the added pause time is near-silent room tone, not the pause\'s own breath noise looped', () => {
  const pacer = new SpeechPacer({ stretch: [3, 3], random: () => 0.5 });
  const breath = tone(200, 200); // -44 dBFS: a quiet breath, below the speech threshold
  const out = run(pacer, [tone(300), breath, quiet(200), tone(300)]);
  const mid = out.subarray(Math.round(0.45 * RATE) * 2, Math.round(0.9 * RATE) * 2);
  assert.ok(SpeechPacer.level(mid) < 0.002, `the added middle stays near silence (${SpeechPacer.level(mid)})`);
});

test('chunk boundaries do not matter: Gemini-sized chunks give the same length as one buffer', () => {
  const reply = Buffer.concat([tone(400), quiet(350), tone(250), quiet(500), tone(300)]);
  const whole = run(new SpeechPacer({ stretch: [2, 2], random: () => 0 }), [reply]);
  const chunks = []; for (let i = 0; i < reply.length; i += 7681) chunks.push(reply.subarray(i, i + 7681));
  assert.equal(run(new SpeechPacer({ stretch: [2, 2], random: () => 0 }), chunks).length, whole.length);
});

test('the bridge sends the paced audio to the avatar, and a new reply starts fresh after an interruption', () => {
  const b = new LiveAvatarBridge({ apiKey: 'test', pacing: { stretch: [2, 2], maxPauseS: 3 } });
  b.pacer.random = () => 0;
  const part = (buf) => ({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: buf.toString('base64') } }] } } });
  b.onModelMessage(part(Buffer.concat([tone(400), quiet(400), tone(400)])));
  b.onModelMessage({ serverContent: { turnComplete: true } });
  const audio = b.queue.map((t) => JSON.parse(t)).filter((m) => m.type === 'agent.speak').map((m) => Buffer.from(m.audio, 'base64'));
  assert.equal(seconds(Buffer.concat(audio)).toFixed(2), '1.60');   // 0.4 + 0.8 + 0.4
  b.onModelMessage(part(tone(300))); b.onModelMessage(part(quiet(300)));
  b.onModelMessage({ serverContent: { interrupted: true } });
  assert.equal(b.pacer.quiet.length, 0, 'the interrupted reply\'s held pause is dropped');
});
