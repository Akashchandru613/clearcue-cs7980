// Real-time feedback: the speaking-rate meter and pace prompt (speech-rate.js), the facial-movement rule (face-coach.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpeechRateMeter, PaceCoach, measureRate } from '../../public/js/speech-rate.js';
import { FaceRule, FACE_RULES } from '../../public/js/face-coach.js';

/** Synthetic speech: voiced bursts (a 200 Hz buzz shaped like a syllable) at a set rate, pauses between phrases. */
function speech({ syllablesPerSecond, seconds, phrase = 2, pause = 0.5, noise = 0.0015 }) {
  const rate = 16000;
  const out = new Float32Array(Math.round(rate * seconds));
  let t = 0.3;
  let inPhrase = 0;
  const period = 1 / syllablesPerSecond;
  while (t < seconds - period) {
    const start = Math.round(t * rate);
    const len = Math.round(period * rate * 0.85);
    for (let i = 0; i < len && start + i < out.length; i++) {
      const env = Math.sin((Math.PI * i) / len) ** 2;
      out[start + i] += 0.3 * env * (Math.sin((2 * Math.PI * 200 * i) / rate) + 0.5 * Math.sin((2 * Math.PI * 600 * i) / rate) + 0.3 * Math.sin((2 * Math.PI * 1200 * i) / rate));
    }
    t += period;
    inPhrase += period;
    if (inPhrase >= phrase) {
      t += pause;
      inPhrase = 0;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] += (Math.random() * 2 - 1) * noise;
  return out;
}

test('the meter counts syllables at the rate they come, leaving pauses out', () => {
  for (const r of [3, 4.5, 6]) {
    const s = measureRate(speech({ syllablesPerSecond: r, seconds: 12 }), { minSpeechSeconds: 0 });
    assert.ok(Math.abs(s.rate - r) / r < 0.2, `${r} syl/s measured as ${s.rate.toFixed(2)}`);
  }
  // pauses do not make a fast speaker slow
  const withPauses = measureRate(speech({ syllablesPerSecond: 6, seconds: 12, pause: 1.5 }), { minSpeechSeconds: 0 }).rate;
  assert.ok(withPauses > 4.8, `6 syl/s with long pauses measured as ${withPauses.toFixed(2)}`);
});

test('silence and background noise are not speech', () => {
  const m = new SpeechRateMeter();
  const quiet = new Float32Array(16000 * 5).map(() => (Math.random() * 2 - 1) * 0.002);
  m.push(quiet);
  assert.equal(m.rate, null);
  assert.equal(m.summary().syllables, 0);
});

test('the pace prompt: fast speech prompts once (then waits), slow speech never, the patient is not counted', () => {
  const run = (samples, opts) => {
    const c = new PaceCoach(opts);
    const prompts = [];
    for (let i = 0; i < samples.length; i += 640) {
      const p = c.push(samples.subarray(i, i + 640), { learnerSpeaking: opts?.learnerSpeaking ?? true });
      if (p) prompts.push({ t: i / 16000, rate: p.rate });
    }
    return prompts;
  };
  const fast = run(speech({ syllablesPerSecond: 6.5, seconds: 15 }));
  assert.equal(fast.length, 1, 'one prompt in 15 s of fast speech (20 s cooldown)');
  assert.ok(fast[0].t < 6, `prompt came at ${fast[0].t.toFixed(1)} s, in time to adjust`);
  assert.equal(run(speech({ syllablesPerSecond: 3.2, seconds: 15 })).length, 0);
  assert.equal(run(speech({ syllablesPerSecond: 6.5, seconds: 15 }), { learnerSpeaking: false }).length, 0);
  assert.equal(run(speech({ syllablesPerSecond: 6.5, seconds: 40 }), { cooldownSeconds: 10 }).length >= 3, true);
});

test('the face rule learns the neutral face, then prompts once per held movement', () => {
  const rule = new FaceRule('smile', { cooldownSeconds: 0 });
  const frame = (smile) => ({ mouthSmileLeft: smile, mouthSmileRight: smile, browDownLeft: 0.05, browDownRight: 0.05 });
  const prompts = [];
  let t = 0;
  const feed = (smile, seconds) => {
    for (let i = 0; i < seconds * 10; i++, t += 0.1) {
      const p = rule.push(smile == null ? null : frame(smile), t);
      if (p) prompts.push({ t, ...p });
    }
  };
  feed(0.02, 4); // neutral: learned
  assert.ok(Math.abs(rule.base - 0.02) < 0.01);
  feed(0.6, 0.3); // too short
  feed(0.02, 1);
  assert.equal(prompts.length, 0);
  feed(0.65, 2); // a held smile
  assert.equal(prompts.length, 1);
  feed(0.02, 1);
  feed(null, 2); // face out of view
  feed(0.7, 1);
  assert.equal(prompts.length, 2);
  assert.equal(rule.movements, 2);
});

test('the face rule is relative to each person: a resting smile does not prompt', () => {
  const rule = new FaceRule('smile', { cooldownSeconds: 0 });
  let n = 0;
  for (let i = 0; i < 100; i++) if (rule.push({ mouthSmileLeft: 0.25, mouthSmileRight: 0.25 }, i / 10)) n++;
  assert.equal(n, 0);
  for (let i = 100; i < 120; i++) if (rule.push({ mouthSmileLeft: 0.7, mouthSmileRight: 0.7 }, i / 10)) n++;
  assert.equal(n, 1);
});

test('the cooldown holds back repeated prompts but still counts the movements', () => {
  const rule = new FaceRule('frown', { cooldownSeconds: 30 });
  const f = (v) => ({ browDownLeft: v, browDownRight: v });
  let prompts = 0;
  let t = 0;
  const feed = (v, s) => {
    for (let i = 0; i < s * 10; i++, t += 0.1) if (rule.push(f(v), t)) prompts++;
  };
  feed(0.05, 4);
  for (let k = 0; k < 3; k++) {
    feed(0.4, 2);
    feed(0.05, 2);
  }
  assert.equal(prompts, 1);
  assert.equal(rule.movements, 3);
  assert.ok(FACE_RULES.frown.prompt && FACE_RULES.smile.prompt);
});
