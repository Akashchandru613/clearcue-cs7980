// Streams a recorded Gemini reply (public/test-assets/lipsync/<id>.{wav,json}) through
// a LipSyncTimeline the way the app does: chunks and transcript pieces at their
// recorded arrival times, PcmPlayer's jitter buffer ("lookahead"), and optionally
// holding playback until the first transcript arrives. Records what the avatar
// would show while each frame plays.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LipSyncTimeline } from '../../public/js/lipsync.js';
import { readWav } from './wav.mjs';

export const SAMPLE_DIR = fileURLToPath(new URL('../../public/test-assets/lipsync/', import.meta.url));

export function loadSample(id) {
  const { samples, rate } = readWav(`${SAMPLE_DIR}${id}.wav`);
  const meta = JSON.parse(readFileSync(`${SAMPLE_DIR}${id}.json`, 'utf8'));
  return { samples, rate, meta };
}

/**
 * @param {{ samples: Float32Array, rate: number, meta: object }} clip
 * @param {{ lookahead?: number, waitForTranscript?: number, transcript?: boolean, lead?: number, delays?: (i: number) => number }} options
 *   waitForTranscript: seconds to hold playback for the first transcript (0 = off);
 *   delays: extra arrival delay (s) for chunk i, to simulate network jitter.
 */
export function streamSample({ samples, rate, meta }, { lookahead = 0.15, waitForTranscript = 0, transcript = true, lead = 0.04, delays = () => 0 } = {}) {
  const tl = new LipSyncTimeline({ sampleRate: rate });
  tl.useTranscript = transcript;
  let offset = 0;
  const events = [
    ...meta.chunks.map((c, i) => ({ at: c.at + delays(i), start: (offset += c.samples) - c.samples, n: c.samples })),
    ...(transcript ? meta.transcript.map((t) => ({ at: t.at, text: t.text })) : []),
  ].sort((a, b) => a.at - b.at || (a.text ? -1 : 1));

  let nextTime = 0;
  let held = waitForTranscript > 0 ? [] : null;
  let holdUntil = waitForTranscript;
  const shown = new Map(); // frame → { label, visemes } while it played
  let frozen = 0;
  const freeze = (now) => {
    for (; frozen < tl.frames.length && tl.frames[frozen].t < now; frozen++) {
      const f = tl.frames[frozen];
      shown.set(f, { label: f.label, visemes: tl.sample(f.t, { lead }).visemes });
    }
  };
  const schedule = (now, chunk) => {
    if (nextTime < now + 0.01) nextTime = now + lookahead;
    tl.push(samples.subarray(chunk.start, chunk.start + chunk.n), nextTime, rate);
    nextTime += chunk.n / rate;
  };
  const release = (now) => {
    for (const chunk of held) schedule(now, chunk);
    held = null;
  };
  for (const e of events) {
    // the AudioContext clock is the wall clock: audio scheduled for time t plays at t
    if (held && e.at >= holdUntil) release(holdUntil);
    freeze(e.at);
    if (e.text) {
      tl.addText(e.text);
      if (held) release(e.at);
      continue;
    }
    if (!e.n) continue;
    if (held) held.push(e);
    else schedule(e.at, e);
  }
  if (held) release(holdUntil);
  tl.endTurn();
  freeze(Infinity);
  return { tl, shown };
}

/** Phoneme segments from the final alignment: { ph, word, start, end }. */
export function segments(tl) {
  const out = [];
  for (const f of tl.frames) {
    if (f.label == null || f.label < 0) continue;
    const last = out[out.length - 1];
    if (last && last.j === f.label) last.end = f.t;
    else out.push({ j: f.label, ph: tl.phones[f.label].ph, w: tl.phones[f.label].word, word: tl.words[tl.phones[f.label].word].text, start: f.t, end: f.t });
  }
  return out;
}
