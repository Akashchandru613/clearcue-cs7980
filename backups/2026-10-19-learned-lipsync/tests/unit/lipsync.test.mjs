// Lip sync: text → phonemes, and the viseme timeline on recorded Gemini replies (run: npm test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { textToWords, wordToPhones, numberToWords, VOWEL_PHONES } from '../../public/js/g2p-en.js';
import { LipSyncTimeline, phoneLayout } from '../../public/js/lipsync.js';
import { PHONE_MODEL, PHONE_DURATION } from '../../public/js/lipsync-model.js';
import { loadSample, streamSample, segments } from '../lipsync/stream.mjs';

const LIPS = ['M', 'B', 'P'];

// ---- text → phonemes -----------------------------------------------------------

test('words become phonemes, with lip consonants where the sound has them', () => {
  const expect = {
    mother: 'M AH DH ER', bought: 'B AO T', apples: 'AE P AH L Z', market: 'M AA R K AH T', Maria: 'M AH R IY AH',
    phone: 'F OW N', knife: 'N AY F', thumb: 'TH AH M', lamb: 'L AE M', school: 'S K UW L', change: 'CH EY N JH',
    vision: 'V IH ZH AH N', nation: 'N EY SH AH N', quick: 'K W IH K', stopped: 'S T AA P T', wanted: 'W AA N T IH D',
    "That's": 'DH AE T S', patient: 'P EY SH AH N T',
  };
  for (const [word, phones] of Object.entries(expect)) assert.equal(wordToPhones(word).join(' '), phones, word);
  // silent letters and digraphs that would wrongly close the lips
  for (const word of ['photo', 'phrase', 'tough', 'laugh']) assert.ok(!wordToPhones(word).some((p) => LIPS.includes(p)), word);
  for (const word of ['comb', 'climb', 'bomb']) assert.equal(wordToPhones(word).filter((p) => p === 'B').length, word === 'bomb' ? 1 : 0, word);
});

test('text → words with pauses at punctuation, numbers spelled out', () => {
  const words = textToWords('Hello, my name is Maria. I have 3 kids — born in 1985!');
  assert.deepEqual(words.map((w) => w.text), ['Hello', 'my', 'name', 'is', 'Maria', 'I', 'have', 'three', 'kids', 'born', 'in', 'nineteen', 'eighty', 'five']);
  assert.deepEqual(words.filter((w) => w.pause).map((w) => [w.text, w.pause]), [['Hello', 1], ['Maria', 2], ['kids', 1], ['five', 2]]);
  assert.equal(numberToWords('20'), 'twenty');
  assert.equal(numberToWords('105'), 'one hundred five');
  assert.equal(numberToWords('2026'), 'two thousand twenty six');
  assert.equal(numberToWords('123456'), 'one two three four five six');
});

test('the trained model covers every phoneme and part the converter can produce', () => {
  const phones = new Set(['SIL', ...VOWEL_PHONES, 'P', 'B', 'T', 'D', 'K', 'G', 'CH', 'JH', 'F', 'V', 'TH', 'DH', 'S', 'Z', 'SH', 'ZH', 'HH', 'M', 'N', 'NG', 'L', 'R', 'W', 'Y']);
  for (const ph of phones) {
    const parts = PHONE_MODEL[ph];
    assert.ok(parts, `no model for ${ph}`);
    const needed = ph === 'SIL' ? 1 : Math.max(...phoneLayout(ph)) + 1;
    assert.ok(parts.length >= needed && parts.every((p) => p.m.length === 8 && p.s.every((s) => s > 0)), `bad model for ${ph}`);
    if (ph !== 'SIL') assert.ok(PHONE_DURATION[ph] > 1, `no duration for ${ph}`);
  }
});

// ---- the timeline on recorded Gemini replies -------------------------------------

/** m/b/p segments and whether closed lips were on screen; other segments that showed closed lips. */
function closures(tl, shown) {
  const segs = segments(tl);
  const pp = (f) => shown.get(f)?.visemes.pp ?? 0;
  const bilabials = segs.filter((s) => LIPS.includes(s.ph));
  const closed = bilabials.filter((s) => tl.frames.some((f) => f.t >= s.start - 0.02 && f.t <= s.end + 0.02 && pp(f) > 0.6));
  const next = (s) => segs[segs.indexOf(s) + 1];
  const wrong = segs.filter((s) => {
    if (LIPS.includes(s.ph) || s.end - s.start < 0.05) return false;
    const until = s.end - (LIPS.includes(next(s)?.ph) ? 0.06 : 0.02); // lips may close a little before an m/b/p
    let run = 0;
    for (const f of tl.frames) {
      if (f.t <= s.start + 0.02 || f.t >= until) continue;
      run = pp(f) > 0.6 && f.rel > -30 ? run + 0.01 : 0;
      if (run >= 0.03) return true;
    }
    return false;
  });
  return { bilabials, closed, wrong, words: new Set(segs.map((s) => s.w)).size };
}

test('Maria (transcript on time): every m, b and p closes the lips, nothing else does, every word is aligned', () => {
  const { tl, shown } = streamSample(loadSample('maria'));
  const r = closures(tl, shown);
  assert.deepEqual(r.bilabials.map((s) => `${s.word}/${s.ph}`), ['my/M', 'name/M', 'Maria/M', 'Some/M', 'bit/B', 'puzzle/P']);
  assert.equal(r.closed.length, r.bilabials.length);
  assert.deepEqual(r.wrong.map((s) => `${s.word}/${s.ph}`), []);
  assert.equal(r.words, tl.words.length);
  // what was on screen while the audio played matches the final alignment
  const agree = tl.frames.filter((f) => shown.get(f)?.label === f.label).length / tl.frames.length;
  assert.ok(agree > 0.9, `shown vs final agreement ${agree}`);
});

test('Ben (transcript about 1.7 s late): waiting for the transcript restores the lip shapes', () => {
  const clip = loadSample('ben');
  const late = closures(...Object.values(streamSample(clip)));
  const waited = closures(...Object.values(streamSample(clip, { waitForTranscript: 2 })));
  assert.equal(waited.closed.length, waited.bilabials.length);
  assert.ok(waited.bilabials.length >= 4);
  assert.ok(late.closed.length < waited.closed.length, 'without waiting, the audio plays before its transcript');
  assert.deepEqual(waited.wrong.map((s) => `${s.word}/${s.ph}`), []);
});

test('network jitter (a chunk 120 ms late) does not break the alignment', () => {
  const clip = loadSample('maria');
  const { tl, shown } = streamSample(clip, { delays: (i) => (i === 12 ? 0.12 : 0) });
  const r = closures(tl, shown);
  assert.equal(r.closed.length, r.bilabials.length);
  assert.equal(r.wrong.length, 0);
});

test('without a transcript the mouth still follows the audio', () => {
  const { tl, shown } = streamSample(loadSample('maria'), { transcript: false });
  assert.ok(tl.frames.every((f) => f.label == null));
  // loud frames are mostly vowels: the mouth should be open, in some vowel shape
  const loud = tl.frames.filter((f) => f.level > 0.5);
  const vowelShape = (f) => ['aa', 'e', 'ih', 'oh', 'ou'].reduce((a, v) => a + (shown.get(f).visemes[v] ?? 0), 0);
  const open = loud.filter((f) => vowelShape(f) > 0.3);
  assert.ok(open.length / loud.length > 0.6, `open mouth on ${open.length}/${loud.length} loud frames`);
  // the kind of mouth shape (closed, teeth, tongue, open, spread, round) mostly agrees with the transcript-aligned one
  const GROUP = { sil: 'rest', pp: 'closed', ff: 'teeth', th: 'tongue', dd: 'tongue', kk: 'tongue', nn: 'tongue', ss: 'tongue', rr: 'tongue', ch: 'round', aa: 'open', e: 'spread', ih: 'spread', oh: 'round', ou: 'round' };
  const group = (v) => {
    const g = {};
    for (const [k, x] of Object.entries(v)) g[GROUP[k]] = (g[GROUP[k]] ?? 0) + x;
    return Object.entries(g).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'rest';
  };
  const aligned = streamSample(loadSample('maria')).tl.frames;
  const pairs = tl.frames.map((f, i) => [f, aligned[i]]).filter(([f, a]) => a?.lv && f.speaking);
  const agree = pairs.filter(([f, a]) => group(f.visemes) === group(a.lv)).length / pairs.length;
  assert.ok(agree > 0.45, `audio-only shapes agree with the aligned ones on ${(agree * 100).toFixed(0)}% of frames`);
  // and closed lips are rare without the transcript to confirm an m, b or p
  const closed = tl.frames.filter((f) => (shown.get(f).visemes.pp ?? 0) > 0.6);
  assert.ok(closed.length / tl.frames.length < 0.05, `closed lips on ${closed.length}/${tl.frames.length} frames`);
  const quiet = tl.frames.filter((f) => !f.speaking);
  assert.ok(quiet.every((f) => (shown.get(f).visemes.aa ?? 0) < 0.2));
});

test('timeline bookkeeping: barge-in clears, gaps restart the analysis, history is capped, analysis is fast', () => {
  const { samples, rate, meta } = loadSample('maria');
  const tl = new LipSyncTimeline({ sampleRate: rate });
  tl.addText(meta.text);
  const chunk = Math.round(rate * 0.16);
  const t0 = performance.now();
  let time = 0;
  // 30 s of speech (the clip four times, with pauses between)
  for (let rep = 0; rep < 5; rep++) {
    for (let i = 0; i < samples.length; i += chunk) {
      tl.push(samples.subarray(i, i + chunk), time, rate);
      time += Math.min(chunk, samples.length - i) / rate;
    }
    time += 0.5; // a gap: the next chunk is not contiguous
    tl.endTurn();
    tl.addText(meta.text);
  }
  const perChunk = (performance.now() - t0) / ((5 * samples.length) / chunk);
  assert.ok(perChunk < 25, `${perChunk.toFixed(1)} ms per 160 ms chunk`);
  assert.ok(tl.frames.length <= 2000, `${tl.frames.length} frames kept`);
  assert.ok(tl.frames.some((f) => f.label != null && f.label >= 0), 'later turns are still aligned');
  assert.ok(tl.sample(time - 1)?.visemes);
  tl.clear();
  assert.equal(tl.frames.length, 0);
  assert.equal(tl.phones.length, 0);
  assert.equal(tl.sample(0), null);
});

// ---- benchmark against speech with known word timings (macOS) -------------------------

const CORPUS = fileURLToPath(new URL('../../.cache/lipsync-corpus.nosync', import.meta.url));
test('word timing on the synthetic-speech corpus', { skip: !existsSync(`${CORPUS}/sentences.txt`) && 'run scripts/make-lipsync-corpus.sh first (macOS)' }, async () => {
  const { evaluateCorpus } = await import('../lipsync/benchmark.mjs');
  const r = evaluateCorpus(CORPUS, { lookahead: 0.15 });
  const s = r.shown.map(Math.abs).sort((a, b) => a - b);
  const median = s[s.length >> 1];
  assert.ok(median < 0.03, `median word-start error ${median}`);
  assert.ok(r.closureHits / r.closureWords > 0.9, `closed ${r.closureHits}/${r.closureWords}`);
  assert.ok(r.falseClosures / r.otherWords < 0.03, `false closures ${r.falseClosures}/${r.otherWords}`);
});

// ---- mouth motion learned from real speakers ---------------------------------------

test('learned mouth motion: rest at silence, open for vowels, rounded for oo/w, closed-ish for b/p/m', async () => {
  const { predictMouth, MouthRetarget, SPEECH_SHAPES } = await import('../../public/js/mouth-motion.js');
  const at = (cls) => predictMouth(() => ({ [cls]: 1 }), 0);
  const sil = at('SIL');
  for (const v of Object.values(sil)) assert.ok(Math.abs(v) < 1e-9, 'silence is the rest pose');
  for (const vowel of ['AA', 'EY', 'EH']) assert.ok(at(vowel).open > at('B').open + 0.1, `${vowel} opens more than b`);
  assert.ok(at('B').open < 0 && at('P').open < 0.01, 'lips together for b/p');
  for (const round of ['UW', 'W']) assert.ok(at(round).pucker > at('IY').pucker + 0.3, `${round} is rounded`);
  for (const character of ['maria', 'ben']) {
    const r = new MouthRetarget(character);
    const w = r.morphs(r.solve(at('W')));
    assert.deepEqual(Object.keys(w).sort(), [...SPEECH_SHAPES].sort());
    assert.ok(Object.values(w).every((x) => x >= 0 && x <= 1));
    assert.ok(w.AU_18_LipPuckerer > 0.5, `${character}: w puckers`);
    const a = r.morphs(r.solve(at('AA')));
    assert.ok(a.AU_26_JawDrop > 0.5 && a.AU_18_LipPuckerer < 0.5, `${character}: aa opens the jaw`);
  }
});

test('the timeline gives phoneme classes for the learned motion, from the transcript or the audio', () => {
  const { tl } = streamSample(loadSample('maria'));
  const segs = segments(tl);
  const m = segs.find((s) => s.word === 'my' && s.ph === 'M');
  assert.deepEqual(tl.classesAt((m.start + m.end) / 2), { M: 1 });
  assert.deepEqual(tl.classesAt(-1), { SIL: 1 });
  const audioOnly = streamSample(loadSample('maria'), { transcript: false }).tl;
  const mid = audioOnly.classesAt((m.start + m.end) / 2);
  assert.ok(Math.abs(Object.values(mid).reduce((a, b) => a + b, 0) - 1) < 0.02, 'audio-only classes are a distribution');
});
