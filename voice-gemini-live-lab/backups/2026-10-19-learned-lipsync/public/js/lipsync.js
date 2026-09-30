// Audio + transcript → viseme timeline for lip sync.
//
// Gemini Live streams speech in ~160 ms PCM chunks, a little ahead of playback,
// and usually sends the output transcription at about the same time as the
// audio. Each chunk is analysed *before* it plays into 10 ms frames stamped with
// the AudioContext time at which that audio will be heard; the avatar reads the
// timeline at "what the listener hears now", with a little anticipation, as real
// lips form a shape slightly before the sound.
//
//  1. Acoustics, per frame: loudness relative to the speaker's peak (how far the
//     mouth moves), voicing, spectral tilt and high-frequency balance, and LPC
//     formants as z-scores against the voice's running statistics.
//  2. Transcript alignment: the transcript is converted to phonemes (g2p-en.js)
//     and force-aligned to the frames by Viterbi over a small HMM: per phoneme
//     part a Gaussian over the frame features, plus typical durations, trained
//     on speech with known word timings (lipsync-model.js). It is re-run on every
//     chunk from an anchor about a second back. The aligned phonemes decide the
//     mouth shapes that audio alone cannot tell apart: closed lips for m/b/p but
//     not n/d/t, teeth on lip for f/v, rounding for w/oo, protrusion for sh/ch.
//     Vowels mix the transcript's vowel with the measured one, and their
//     opening follows the loudness.
//  3. Without a transcript (or ahead of it), every phoneme model scores the frame
//     and the likely shapes are mixed by their posterior.
// The output uses the 15 Oculus viseme classes the 3D models carry.

import { textToWords, VOWEL_PHONES } from './g2p-en.js';
import { PHONE_MODEL, PHONE_DURATION } from './lipsync-model.js';
import { CLASS_OF } from './mouth-model.js';

export const LIP_VISEMES = ['sil', 'pp', 'ff', 'th', 'dd', 'kk', 'ch', 'ss', 'nn', 'rr', 'aa', 'e', 'ih', 'oh', 'ou'];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[s.length >> 1];
};

/** In-place iterative radix-2 FFT. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k + len / 2] = re[i + k] - ar;
        im[i + k + len / 2] = im[i + k] - ai;
        re[i + k] += ar;
        im[i + k] += ai;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** Levinson–Durbin: autocorrelation r[0..p] → LPC coefficients a[0..p] (a[0] = 1). */
function levinson(r, p) {
  const a = new Float64Array(p + 1);
  const tmp = new Float64Array(p + 1);
  a[0] = 1;
  let err = r[0];
  if (err <= 0) return null;
  for (let i = 1; i <= p; i++) {
    let acc = r[i];
    for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
    const k = -acc / err;
    tmp.set(a);
    for (let j = 1; j < i; j++) a[j] = tmp[j] + k * tmp[i - j];
    a[i] = k;
    err *= 1 - k * k;
    if (err <= 0) return null;
  }
  return a;
}

/** F1–F3 from the LPC envelope of a 12 kHz frame. */
function formants(frame12k, sr12) {
  const n = frame12k.length;
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const pre = frame12k[i] - 0.94 * (i ? frame12k[i - 1] : 0);
    x[i] = pre * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
  }
  const p = 12;
  const r = new Float64Array(p + 1);
  for (let lag = 0; lag <= p; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += x[i] * x[i - lag];
    r[lag] = s;
  }
  r[0] *= 1.0001;
  const a = levinson(r, p);
  if (!a) return null;
  const bins = 220;
  const step = 5000 / bins;
  const env = new Float64Array(bins);
  for (let b = 0; b < bins; b++) {
    const w = (2 * Math.PI * (b + 0.5) * step) / sr12;
    let re = 0;
    let im = 0;
    for (let k = 0; k <= p; k++) {
      re += a[k] * Math.cos(w * k);
      im -= a[k] * Math.sin(w * k);
    }
    env[b] = -10 * Math.log10(re * re + im * im + 1e-12);
  }
  const peaks = [];
  for (let b = 1; b < bins - 1; b++) if (env[b] > env[b - 1] && env[b] >= env[b + 1]) peaks.push((b + 0.5) * step);
  const f1 = peaks.find((f) => f >= 180 && f <= 1150);
  if (f1 === undefined) return null;
  const f2 = peaks.find((f) => f > f1 + 180 && f >= 600 && f <= 3400);
  const f3 = f2 === undefined ? undefined : peaks.find((f) => f > f2 + 200 && f <= 4600);
  return { f1, f2: f2 ?? f1 + 900, f3: f3 ?? null };
}


// ---- alignment model ------------------------------------------------------------
//
// Each phoneme is a short chain of HMM sub-states grouped into parts (a stop is
// closure then release, a diphthong has a start and an end). Every part has a
// diagonal Gaussian over the frame features below, and every phoneme a typical
// duration; both are trained on speech with known word timings by
// tests/lipsync/calibrate.mjs and stored in lipsync-model.js.

// Frame features: loudness re the speaker's peak, mid band (0.8–3 kHz) re its peak,
// spectral tilt (0.8–3 kHz vs 80–500 Hz), share above 1.5 kHz, voicing, and when
// formants were found: F1 and F2 z-scores and log(F3/F2).
export const FEATURES = ['rel', 'midRel', 'tilt', 'hf', 'voicing', 'z1', 'z2', 'z3'];

const DIPHTHONGS = new Set(['AW', 'AY', 'EY', 'OW', 'OY']);
const STOPS = new Set(['P', 'B', 'T', 'D', 'K', 'G']);
const PH = 0; // HMM state kinds
const PAUSE = 1;
const FREE = 2;
/** Sub-states of a phoneme as a list of part indices, e.g. a stop = [closure, closure, release]. */
export function phoneLayout(ph) {
  if (DIPHTHONGS.has(ph)) return [0, 0, 1, 1];
  if (VOWEL_PHONES.has(ph)) return [0, 0, 0];
  if (STOPS.has(ph)) return [0, 0, 1];
  if (ph === 'CH' || ph === 'JH') return [0, 1, 1];
  if (ph === 'S' || ph === 'Z' || ph === 'SH' || ph === 'ZH') return [0, 0, 0];
  if (ph === 'HH' || ph === 'DH') return [0];
  return [0, 0]; // nasals, liquids, glides, f v th
}

/** Gaussian log-likelihood of a frame under one part model (each dimension capped at 3σ). */
export function loglik(f, mdl) {
  const x = f.x;
  let ll = 0;
  for (let d = 0; d < 5; d++) {
    const u = (x[d] - mdl.m[d]) / mdl.s[d];
    ll -= 0.5 * Math.min(u * u, 9) + mdl.ls[d];
  }
  if (x[5] == null) return ll + mdl.lnpf;
  ll += mdl.lpf;
  for (let d = 5; d < (x[7] == null ? 7 : 8); d++) {
    const u = (x[d] - mdl.m[d]) / mdl.s[d];
    ll -= 0.5 * Math.min(u * u, 9) + mdl.ls[d];
  }
  return ll;
}

/** Precompute log σ and log p(formants) for a model table. */
export function prepareModel(table) {
  const out = {};
  for (const [ph, parts] of Object.entries(table)) {
    out[ph] = parts.map((p) => ({ ...p, ls: p.s.map(Math.log), lpf: Math.log(clamp(p.pf, 0.02, 0.98)), lnpf: Math.log(1 - clamp(p.pf, 0.02, 0.98)) }));
  }
  return out;
}
const MODEL = prepareModel(PHONE_MODEL);
const AUDIO_ONLY_WEIGHT = 0.35; // posterior temperature for audio-only shapes

export const ALIGN_DEFAULTS = {
  acousticWeight: 0.35, // features are correlated, so each frame counts for less than independent evidence
  freeScore: -11, // per-frame score (before weighting) of speech whose transcript has not arrived yet
  rate: 0.8, // phoneme durations relative to the calibration voices
  pauseStay: 0.97,
  pauseEntry: [-4, -1, 0, 0], // by punctuation after the word: none, comma, sentence, turn end
  commitFrames: 100, // frames behind the newest one that are final
  tentativeFrames: 8, // a phoneme that started fewer frames than this before the newest audio is not shown yet
};
/** Self-loop and exit log probabilities per sub-state, from the phoneme's typical duration. */
function durationCosts(ph, n, rate) {
  const frames = (PHONE_DURATION[ph] ?? 8) * rate;
  const p = clamp(1 - n / frames, 0.05, 0.92);
  return [Math.log(p), Math.log(1 - p)];
}
// Cost of the speaker leaving a phoneme out ("wan' to", "'im", reduced vowels).
function skipCost(ph) {
  if (ph === 'HH') return -1.5;
  if (ph === 'T' || ph === 'D' || ph === 'DH') return -3;
  if (ph === 'AH' || ph === 'IH' || ph === 'ER') return -4;
  return VOWEL_PHONES.has(ph) ? -7 : -5;
}

// Mouth shapes per phoneme. Consonants: [viseme, weight]; how much of the
// neighbouring vowel's shape they keep (lips are free during tongue consonants).
const CONSONANT_VISEME = {
  P: ['pp', 1], B: ['pp', 1], M: ['pp', 1], F: ['ff', 1], V: ['ff', 0.9], TH: ['th', 0.9], DH: ['th', 0.7],
  T: ['dd', 0.7], D: ['dd', 0.7], N: ['nn', 0.7], L: ['nn', 0.6], K: ['kk', 0.7], G: ['kk', 0.7], NG: ['kk', 0.6],
  S: ['ss', 0.9], Z: ['ss', 0.8], SH: ['ch', 1], ZH: ['ch', 0.9], CH: ['ch', 1], JH: ['ch', 1], R: ['rr', 0.8], W: ['ou', 1], Y: ['ih', 0.7], HH: [null, 0],
};
const COART = { P: 0, B: 0, M: 0, F: 0.1, V: 0.1, TH: 0.2, DH: 0.3, T: 0.45, D: 0.45, N: 0.45, L: 0.5, K: 0.45, G: 0.45, NG: 0.4, S: 0.25, Z: 0.3, SH: 0.1, ZH: 0.1, CH: 0.1, JH: 0.1, R: 0.3, W: 0.1, Y: 0.4, HH: 0.8 };
const VOWEL_VISEME = {
  AA: { aa: 1 }, AE: { aa: 0.75, e: 0.35 }, AH: { aa: 0.7, e: 0.15 }, AO: { oh: 1 }, EH: { e: 1 }, ER: { rr: 0.7, e: 0.25 },
  IH: { ih: 0.85, e: 0.2 }, IY: { ih: 1 }, UH: { ou: 0.6, oh: 0.35 }, UW: { ou: 1 },
  AW: [{ aa: 1 }, { ou: 0.9 }], AY: [{ aa: 1 }, { ih: 0.9 }], EY: [{ e: 1 }, { ih: 0.8 }], OW: [{ oh: 1 }, { ou: 0.9 }], OY: [{ oh: 1 }, { ih: 0.8 }],
};
const VOWEL_SHAPES = ['aa', 'e', 'ih', 'oh', 'ou'];
const OPEN_SHAPES = ['aa', 'e', 'ih', 'oh', 'ou', 'rr', 'nn', 'dd', 'kk', 'th'];

function vowelShape(ph, pos) {
  const v = VOWEL_VISEME[ph];
  if (!Array.isArray(v)) return v;
  const k = clamp((pos - 0.35) / 0.55, 0, 1); // glide in the second half
  const out = {};
  for (const [name, w] of Object.entries(v[0])) out[name] = (out[name] ?? 0) + w * (1 - k);
  for (const [name, w] of Object.entries(v[1])) out[name] = (out[name] ?? 0) + w * k;
  return out;
}

// Audio-only mouth shapes (no transcript, or audio ahead of it): every phoneme
// part's model scores the frame, and the shapes of the likely parts are mixed by
// their posterior, so an unclear closure (m or n? b or d?) shows half-closed lips
// rather than the wrong closure.
const PARTS = [];
for (const [ph, parts] of Object.entries(MODEL)) {
  parts.forEach((mdl, k) => {
    let shape;
    if (ph === 'SIL') shape = { sil: 1 };
    else if (VOWEL_PHONES.has(ph)) shape = vowelShape(ph, k ? 0.85 : 0.15);
    else {
      const [vis, weight] = CONSONANT_VISEME[ph] ?? [null, 0];
      const release = k > 0 && STOPS.has(ph); // a stop's release: the lips are already opening
      shape = vis ? { [vis]: weight * (release ? 0.4 : 1) } : {};
    }
    PARTS.push({ mdl, shape, vowel: VOWEL_PHONES.has(ph), cls: ph === 'SIL' ? 'SIL' : CLASS_OF[ph] ?? 'AH' });
  });
}
function acousticVisemes(f) {
  if (!f.speaking || f.level < 0.04) {
    f.post = { SIL: 1 };
    return { sil: 1 };
  }
  const amp = clamp(0.3 + 0.8 * f.level, 0.3, 1);
  const ll = PARTS.map((p) => AUDIO_ONLY_WEIGHT * loglik(f, p.mdl));
  const top = Math.max(...ll);
  let sum = 0;
  const post = ll.map((v) => {
    const e = Math.exp(v - top);
    sum += e;
    return e;
  });
  const out = {};
  const classes = {}; // posterior per mouth-model class, for the learned mouth motion
  PARTS.forEach((p, i) => {
    const w = post[i] / sum;
    if (w < 0.01) return;
    classes[p.cls] = (classes[p.cls] ?? 0) + w;
    for (const [name, v] of Object.entries(p.shape)) out[name] = (out[name] ?? 0) + w * v * (p.vowel ? amp : 1);
  });
  let total = 0;
  for (const v of Object.values(classes)) total += v;
  for (const k of Object.keys(classes)) classes[k] /= total;
  f.post = classes;
  return out;
}

export class LipSyncTimeline {
  constructor({ sampleRate = 24000, hop = 0.01, window = 0.03, vowelFromAudio = 0.3, align = {} } = {}) {
    this.p = { ...ALIGN_DEFAULTS, ...align };
    this.sr = sampleRate;
    this.hop = Math.round(sampleRate * hop);
    this.win = Math.round(sampleRate * window);
    this.fftSize = 1 << Math.ceil(Math.log2(this.win));
    this.vowelFromAudio = vowelFromAudio; // share of a vowel's shape taken from the measured formants
    this.useTranscript = true;
    this.peakDb = -30;
    this.peakMidDb = -40;
    this.pitchHistory = [];
    this.fstats = { m1: Math.log(520), v1: 0.32 ** 2, m2: Math.log(1600), v2: 0.28 ** 2, n: 0 };
    this.clear();
  }

  /** Drop everything (barge-in): audio frames, transcript and alignment. */
  clear() {
    this.frames = [];
    this.tail = new Float32Array(0); // samples carried over from the previous chunk
    this.tailEnd = null; // AudioContext time at which `tail` ends
    this.prevF = null;
    this.words = []; // { text, phones, pause, start } across turns
    this.phones = []; // { ph, word, states, skip }
    this.turnText = '';
    this.turnWordStart = 0;
    this.anchor = { type: 'free', phone: 0 };
    this.anchorFrame = 0;
  }

  /** Analyse one chunk of mono samples that will start playing at AudioContext time `startTime`. */
  push(samples, startTime, sampleRate = this.sr) {
    if (sampleRate !== this.sr) {
      this.sr = sampleRate;
      this.hop = Math.round(sampleRate * 0.01);
      this.win = Math.round(sampleRate * 0.03);
      this.fftSize = 1 << Math.ceil(Math.log2(this.win));
    }
    // Join with the previous chunk only when playback is contiguous.
    const contiguous = this.tailEnd != null && Math.abs(startTime - this.tailEnd) < 0.005;
    const head = contiguous ? this.tail : new Float32Array(0);
    const buf = new Float32Array(head.length + samples.length);
    buf.set(head);
    buf.set(samples, head.length);
    const bufStart = startTime - head.length / this.sr;

    let pos = 0;
    for (; pos + this.win <= buf.length; pos += this.hop) {
      const t = bufStart + (pos + this.win / 2) / this.sr;
      this.frames.push(this.analyse(buf.subarray(pos, pos + this.win), t));
    }
    this.tail = buf.slice(pos);
    this.tailEnd = startTime + samples.length / this.sr;
    this.align();
    // keep ~20 s of history (never past the alignment anchor)
    const excess = Math.min(this.frames.length - 2000, this.anchorFrame - 10);
    if (excess > 0) {
      this.frames.splice(0, excess);
      this.anchorFrame -= excess;
    }
  }

  /** Append output-transcription text for the current turn. */
  addText(text) {
    if (!text) return;
    this.turnText += text;
    this.rebuildTurn();
    this.align();
  }

  /** The current turn is over: its last word is complete and a long pause may follow. */
  endTurn() {
    if (this.words.length > this.turnWordStart) this.words[this.words.length - 1].pause = 3;
    this.turnText = '';
    this.turnWordStart = this.words.length;
  }

  rebuildTurn() {
    const words = textToWords(this.turnText);
    this.words.length = this.turnWordStart;
    let phoneStart = this.turnWordStart ? this.words[this.turnWordStart - 1].start + this.words[this.turnWordStart - 1].phones.length : 0;
    this.phones.length = phoneStart;
    for (const w of words) {
      const index = this.words.length;
      let lastVowel = w.phones.length - 1;
      while (lastVowel > 0 && !VOWEL_PHONES.has(w.phones[lastVowel])) lastVowel--;
      this.words.push({ ...w, start: phoneStart, lastVowel: phoneStart + lastVowel });
      for (const ph of w.phones) this.phones.push({ ph, word: index, states: phoneLayout(ph), skip: skipCost(ph) });
      phoneStart += w.phones.length;
    }
    // the last word may still be growing ("Mar" + "ia"); keep the anchor inside known text
    const a = this.anchor;
    if ((a.type === 'phone' && a.phone >= this.phones.length) || (a.type === 'pause' && a.word >= this.words.length)) {
      this.anchor = { type: 'free', phone: this.phones.length };
    }
  }

  // ---- acoustic analysis --------------------------------------------------------
  analyse(x, t) {
    const n = x.length;
    let e = 0;
    for (let i = 0; i < n; i++) e += x[i] * x[i];
    const db = 10 * Math.log10(e / n + 1e-10);

    // Spectrum (Hann window, zero-padded FFT) → band energies
    const N = this.fftSize;
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    for (let i = 0; i < n; i++) re[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
    fft(re, im);
    const binHz = this.sr / N;
    const band = (lo, hi) => {
      let s = 0;
      for (let b = Math.ceil(lo / binHz); b <= Math.min(N / 2 - 1, Math.floor(hi / binHz)); b++) s += re[b] * re[b] + im[b] * im[b];
      return s;
    };
    const low = band(80, 500);
    const mid = band(800, 3000);
    const hi1 = band(1500, 5000);
    const hi2 = band(5000, Math.min(11000, this.sr / 2 - 100));
    const total = band(80, Math.min(11000, this.sr / 2 - 100)) + 1e-12;
    const midDb = 10 * Math.log10(mid / N + 1e-12);
    const hf = (hi1 + hi2) / total; // share of energy above 1.5 kHz

    // Voicing and pitch: normalised autocorrelation for 70–400 Hz. The shortest
    // lag that comes close to the best peak is the period (longer ones are octave errors).
    let voicing = 0;
    let bestLag = 0;
    if (db > -60) {
      const minLag = Math.floor(this.sr / 400);
      const maxLag = Math.min(n - 1, Math.floor(this.sr / 70));
      const corr = new Float32Array(maxLag + 2);
      for (let lag = minLag; lag <= maxLag; lag += 2) {
        let s = 0;
        let ea = 0;
        let eb = 0;
        for (let i = 0; i + lag < n; i += 2) {
          s += x[i] * x[i + lag];
          ea += x[i] * x[i];
          eb += x[i + lag] * x[i + lag];
        }
        corr[lag] = s / Math.sqrt(ea * eb + 1e-12);
        if (corr[lag] > voicing) voicing = corr[lag];
      }
      for (let lag = minLag + 2; lag <= maxLag - 2; lag += 2) {
        if (corr[lag] >= 0.9 * voicing && corr[lag] >= corr[lag - 2] && corr[lag] >= corr[lag + 2]) {
          bestLag = lag;
          break;
        }
      }
    }
    if (voicing > 0.75 && bestLag) {
      this.pitchHistory.push(this.sr / bestLag);
      if (this.pitchHistory.length > 60) this.pitchHistory.shift();
    }
    const tilt = 10 * Math.log10((mid + 1e-12) / (low + 1e-12)); // 0.8–3 kHz vs 80–500 Hz: low for nasals, l, w, oo

    // Formants on a 12 kHz copy
    let f = null;
    if (db > -55 && hf < 0.6) {
      const half = new Float32Array(n >> 1);
      for (let i = 0; i < half.length; i++) half[i] = (x[2 * i] + x[2 * i + 1]) * 0.5;
      f = formants(half, this.sr / 2);
    }
    if (f && this.prevF) {
      f = { f1: 0.6 * f.f1 + 0.4 * this.prevF.f1, f2: 0.6 * f.f2 + 0.4 * this.prevF.f2, f3: f.f3 && this.prevF.f3 ? 0.6 * f.f3 + 0.4 * this.prevF.f3 : f.f3 };
    }
    if (f) this.prevF = f;

    // Speaker normalisation: formants as z-scores (log Hz) against this voice's running statistics
    const fs = this.fstats;
    const vowelLike = f && voicing > 0.7 && hf < 0.3 && tilt > -18;
    if (vowelLike) {
      const a = Math.max(0.004, 1 / (fs.n + 25));
      const l1 = Math.log(f.f1);
      const l2 = Math.log(f.f2);
      fs.m1 += a * (l1 - fs.m1);
      fs.v1 += a * ((l1 - fs.m1) ** 2 - fs.v1);
      fs.m2 += a * (l2 - fs.m2);
      fs.v2 += a * ((l2 - fs.m2) ** 2 - fs.v2);
      fs.n++;
    }
    const z = f ? [(Math.log(f.f1) - fs.m1) / Math.sqrt(fs.v1), (Math.log(f.f2) - fs.m2) / Math.sqrt(fs.v2), f.f3 ? Math.log(f.f3 / f.f2) : null] : null;
    const f0 = this.pitchHistory.length >= 5 ? median(this.pitchHistory) : 180;

    // Loudness relative to the speaker's recent peak (overall and in the 0.8–3 kHz band)
    this.peakDb = Math.max(db, this.peakDb - 0.04);
    this.peakMidDb = Math.max(midDb, this.peakMidDb - 0.04);
    const rel = db - this.peakDb;
    const midRel = midDb - this.peakMidDb;
    const speaking = db > -58 && rel > -34;
    const level = speaking ? clamp((rel + 30) / 30, 0, 1) ** 0.8 : 0;

    const frame = { t, db, rel, midDb, midRel, tilt, hf, voicing, f0, f1: f?.f1 ?? null, f2: f?.f2 ?? null, f3: f?.f3 ?? null, z, speaking, level };
    frame.x = [rel, midRel, tilt, hf, voicing, z?.[0] ?? null, z?.[1] ?? null, z?.[2] ?? null];
    frame.visemes = acousticVisemes(frame); // from the audio alone
    frame.label = null; // aligned phoneme index, -1 for a pause, null if unknown
    frame.lv = null; // mouth shape from the aligned phoneme
    return frame;
  }

  // ---- transcript alignment -------------------------------------------------------

  /**
   * Viterbi forced alignment of the known phonemes to the frames from the anchor
   * on. Frames more than a second behind the newest one are committed (they have
   * been heard already), which keeps every run small.
   */
  align() {
    const F = this.frames;
    const t0 = this.anchorFrame;
    const T = F.length - t0;
    if (T <= 0 || !this.useTranscript) return;
    if (!this.phones.length && this.anchor.type === 'free') {
      for (let t = t0; t < F.length; t++) [F[t].label, F[t].lv] = [null, null];
      return;
    }
    const g = this.buildGraph(T);
    const S = g.kind.length;
    let prev = new Float64Array(S).fill(-Infinity);
    let cur = new Float64Array(S);
    const back = new Int32Array(T * S);
    const { acousticWeight, freeScore } = this.p;
    const em = (f, s) => acousticWeight * (g.model[s] ? loglik(f, g.model[s]) : freeScore);
    for (const [s, cost] of g.start) prev[s] = cost + em(F[t0], s);
    for (let t = 1; t < T; t++) {
      const f = F[t0 + t];
      for (let s = 0; s < S; s++) {
        let best = prev[s] + g.stay[s];
        let arg = s;
        const preds = g.preds[s];
        for (let k = 0; k < preds.length; k += 2) {
          const v = prev[preds[k]] + preds[k + 1];
          if (v > best) [best, arg] = [v, preds[k]];
        }
        cur[s] = best === -Infinity ? -Infinity : best + em(f, s);
        back[t * S + s] = arg;
      }
      [prev, cur] = [cur, prev];
    }
    let s = 0;
    for (let k = 1; k < S; k++) if (prev[k] > prev[s]) s = k;
    const path = new Int32Array(T);
    for (let t = T - 1; t >= 0; t--) {
      path[t] = s;
      if (t) s = back[t * S + s];
    }
    // labels: phoneme index, -1 = pause, null = audio without transcript
    for (let t = 0; t < T; t++) {
      const st = path[t];
      F[t0 + t].label = g.kind[st] === PH ? g.phone[st] : g.kind[st] === PAUSE ? -1 : null;
    }
    this.relabel(Math.max(0, t0 - 30), F.length);

    // commit everything older than ~1 s
    const commit = T - this.p.commitFrames;
    if (commit > 20) {
      const st = path[commit];
      this.anchorFrame = t0 + commit;
      if (g.kind[st] === PH) this.anchor = { type: 'phone', phone: g.phone[st], sub: g.sub[st] };
      else if (g.kind[st] === PAUSE) this.anchor = { type: 'pause', word: g.word[st] };
      else this.anchor = { type: 'free', phone: st === g.freeEnd ? this.phones.length : g.firstPhone };
    }
  }

  /** States from the anchor to the end of the known transcript (only as many as T frames can reach). */
  buildGraph(T) {
    const P = this.phones;
    const W = this.words;
    const g = { kind: [], model: [], stay: [], preds: [], phone: [], sub: [], word: [], start: [], freeEnd: -1, firstPhone: 0 };
    const add = (kind, model, stay, phone, sub, word) => {
      g.kind.push(kind);
      g.model.push(model);
      g.stay.push(stay);
      g.preds.push([]);
      g.phone.push(phone);
      g.sub.push(sub);
      g.word.push(word);
      return g.kind.length - 1;
    };
    const link = (from, to, cost) => from != null && to != null && g.preds[to].push(from, cost);
    const silence = MODEL.SIL[0];
    const pauseStay = Math.log(this.p.pauseStay);
    const pauseEntry = this.p.pauseEntry;

    const a = this.anchor;
    const firstPhone = a.type === 'phone' ? a.phone : a.type === 'pause' ? (W[a.word + 1]?.start ?? P.length) : a.phone;
    const firstSub = a.type === 'phone' ? a.sub : 0;
    g.firstPhone = firstPhone;
    let entry = null; // a free or pause state before the first phone
    if (a.type === 'pause') entry = add(PAUSE, silence, pauseStay, -1, 0, a.word);
    else if (a.type === 'free') entry = add(FREE, null, 0, -1, 0, -1);
    if (entry != null) g.start.push([entry, 0]);

    // a chain of sub-states per phoneme, and an optional pause at each word end
    const first = [];
    const last = [];
    const exit = []; // log probability of leaving phone j's last sub-state
    const pause = [];
    let budget = T + 8;
    let end = firstPhone;
    for (let j = firstPhone; j < P.length && budget > 0; j++, end++) {
      const { ph, states } = P[j];
      const parts = MODEL[ph] ?? MODEL.AH;
      // phrase-final lengthening: the end of a word before punctuation is drawn out
      const w = W[P[j].word];
      const stretch = w.pause > 0 && j >= w.lastVowel ? (VOWEL_PHONES.has(ph) ? 2 : 1.4) : 1;
      const [stay, leave] = durationCosts(ph, states.length, this.p.rate * stretch);
      for (let k = j === firstPhone ? firstSub : 0; k < states.length; k++) {
        const st = add(PH, parts[Math.min(states[k], parts.length - 1)], stay, j, k, P[j].word);
        if (first[j] == null) first[j] = st;
        else link(st - 1, st, leave);
        last[j] = st;
      }
      exit[j] = leave;
      budget -= states.length;
      if (j + 1 === P.length || P[j + 1].word !== P[j].word) {
        pause[j] = add(PAUSE, silence, pauseStay, -1, 0, P[j].word);
        link(last[j], pause[j], leave + (pauseEntry[W[P[j].word].pause] ?? 0));
      }
    }
    if (a.type === 'phone' && first[firstPhone] != null) g.start.push([first[firstPhone], 0]);

    const wordStart = (j) => W[P[j].word].start === j;
    for (let j = firstPhone; j < end; j++) {
      if (j > firstPhone) {
        link(last[j - 1], first[j], exit[j - 1]);
        link(pause[j - 1], first[j], 0);
      } else if (a.type === 'pause') link(entry, first[j], 0);
      // skip phone j-1
      if (j - 1 > firstPhone) {
        link(last[j - 2], first[j], exit[j - 2] + P[j - 1].skip);
        if (wordStart(j - 1)) link(pause[j - 2], first[j], P[j - 1].skip);
      } else if (j - 1 === firstPhone && a.type === 'pause') link(entry, first[j], P[j - 1].skip);
      // audio that was ahead of its transcript continues into the next word (or, at a cost, a later one)
      if (a.type === 'free' && wordStart(j)) {
        const skipped = P[j].word - (P[firstPhone]?.word ?? 0);
        if (skipped < 3) link(entry, first[j], -6 * skipped);
      }
    }
    if (end === P.length) {
      g.freeEnd = add(FREE, null, 0, -1, 0, -1);
      if (end > firstPhone) {
        link(last[end - 1], g.freeEnd, exit[end - 1] - 1);
        link(pause[end - 1], g.freeEnd, 0);
      } else if (a.type === 'pause') link(entry, g.freeEnd, 0);
    }
    return g;
  }

  /** Mouth shapes for frames [from, to) from their aligned phonemes. */
  relabel(from, to) {
    const F = this.frames;
    const P = this.phones;
    let i = from;
    while (i < to) {
      const label = F[i].label;
      let j = i;
      while (j < to && F[j].label === label) j++;
      // segment [i, j) shares one label. A segment that has only just started at the
      // newest audio is a guess (the end of "hello" can pass for the "m" of "my"
      // until the next chunk shows the pause); it uses the audio-only shapes.
      const tentative = j === F.length && j - i < this.p.tentativeFrames;
      for (let k = i; k < j; k++) {
        const pos = (k - i + 0.5) / (j - i);
        F[k].lv = label == null || tentative ? null : label === -1 ? { sil: 1 } : this.phoneVisemes(label, pos, F[k]);
      }
      i = j;
    }
  }

  phoneVisemes(j, pos, f) {
    const P = this.phones;
    const ph = P[j].ph;
    const amp = clamp(0.3 + 0.8 * f.level, 0.3, 1);
    if (VOWEL_PHONES.has(ph)) return this.vowelVisemes(ph, pos, f, amp);
    // Closed lips cannot make a hiss or a loud open vowel: if the frame has one,
    // the alignment is off here (usually briefly, at the newest audio), so trust the sound.
    if (CONSONANT_VISEME[ph]?.[0] === 'pp' && ((f.hf > 0.7 && f.rel > -20) || (f.tilt > -6 && f.rel > -4 && f.midRel > -6))) return f.visemes;
    const [vis, weight] = CONSONANT_VISEME[ph] ?? [null, 0];
    const out = vis ? { [vis]: weight } : {};
    const co = COART[ph] ?? 0.3;
    if (co > 0) {
      // the nearest vowel (next one first: lips anticipate it)
      let k = j + 1;
      while (k < P.length && k < j + 4 && !VOWEL_PHONES.has(P[k].ph)) k++;
      if (!(k < P.length && VOWEL_PHONES.has(P[k].ph))) for (k = j - 1; k >= 0 && k > j - 4 && !VOWEL_PHONES.has(P[k].ph); k--);
      if (k >= 0 && k < P.length && VOWEL_PHONES.has(P[k].ph)) {
        const v = vowelShape(P[k].ph, k > j ? 0 : 1);
        for (const [name, w] of Object.entries(v)) out[name] = (out[name] ?? 0) + w * co * Math.max(0.5, amp);
      }
    }
    return out;
  }

  vowelVisemes(ph, pos, f, amp) {
    const text = vowelShape(ph, pos);
    const out = {};
    let tsum = 0;
    for (const v of Object.values(text)) tsum += v;
    // the measured formants (for the monophthong part only)
    const ac = f.visemes;
    let asum = 0;
    for (const v of VOWEL_SHAPES) asum += ac[v] ?? 0;
    const beta = asum > 0.05 && !DIPHTHONGS.has(ph) && ph !== 'ER' ? this.vowelFromAudio : 0;
    for (const [name, w] of Object.entries(text)) out[name] = (w / Math.max(1, tsum)) * (1 - beta) * Math.max(1, tsum);
    if (beta) for (const v of VOWEL_SHAPES) if (ac[v]) out[v] = (out[v] ?? 0) + (ac[v] / asum) * beta;
    for (const k of Object.keys(out)) out[k] *= amp;
    return out;
  }

  /**
   * Phoneme classes (mouth-model.js) at time t, for the learned mouth motion: the
   * aligned phoneme where the transcript is aligned, else the audio-only posterior.
   * Beyond the newest audio the last frame holds; before the first, silence.
   */
  classesAt(t) {
    const F = this.frames;
    if (!F.length || t < F[0].t - 0.01) return { SIL: 1 };
    let lo = 0;
    let hi = F.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (F[mid].t <= t) lo = mid;
      else hi = mid - 1;
    }
    const f = F[lo];
    if (t > f.t + 0.3) return { SIL: 1 }; // after the audio ended
    if (f.label === -1) return { SIL: 1 };
    if (f.label != null && f.lv) return { [CLASS_OF[this.phones[f.label].ph] ?? 'AH']: 1 };
    return f.post ?? { SIL: 1 };
  }

  /**
   * Visemes at AudioContext time `t` (what the listener hears now), averaged over a
   * short window shifted `lead` seconds ahead so lips anticipate the sound. Lip
   * contacts (p b m, f v) are different: they close only `closeLead` early (so a
   * short "z" before "m" keeps its shape) and hold until the sound releases them,
   * because the release is what makes the sound.
   */
  sample(t, { lead = 0.04, span = 0.04, closeLead = Math.min(lead, 0.025) } = {}) {
    const F = this.frames;
    if (!F.length || t < F[0].t - 0.05) return null;
    if (t > F[F.length - 1].t + 0.08) return { visemes: { sil: 1 }, level: 0, emphasis: 0, aligned: false };
    const center = t + lead;
    const from = Math.min(center - span, t - 0.01);
    // binary search for the first frame ≥ from
    let lo = 0;
    let hi = F.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (F[mid].t < from) lo = mid + 1;
      else hi = mid;
    }
    const out = {};
    let wsum = 0;
    let level = 0;
    let emphasis = 0;
    let closed = 0; // strongest lip closure / lip-teeth contact between now and `lead` ahead
    let closedShape = 'pp';
    let aligned = 0;
    for (let i = lo; i < F.length && F[i].t <= center + span; i++) {
      const v = F[i].lv ?? F[i].visemes;
      if (F[i].t >= t - 0.01 && F[i].t <= t + closeLead) {
        const pp = (v.pp ?? 0) * 0.95;
        const ff = (v.ff ?? 0) * 0.85;
        if (Math.max(pp, ff) > closed) [closed, closedShape] = [Math.max(pp, ff), pp >= ff ? 'pp' : 'ff'];
      }
      const w = 1 - Math.abs(F[i].t - center) / span; // triangular kernel
      if (w <= 0) continue;
      if (F[i].lv) aligned += w;
      wsum += w;
      level += F[i].level * w;
      for (const [k, val] of Object.entries(v)) out[k] = (out[k] ?? 0) + val * w;
      if (i > 2 && F[i].db - F[i - 3].db > 7 && F[i].level > 0.4) emphasis = Math.max(emphasis, w);
    }
    if (!wsum) return { visemes: { sil: 1 }, level: 0, emphasis: 0, aligned: false };
    for (const k of Object.keys(out)) out[k] /= wsum;
    // Closures must actually close: keep their peak, and let the jaw come up for them.
    if (closed > 0.3) {
      out[closedShape] = Math.max(out[closedShape] ?? 0, closed);
      for (const k of OPEN_SHAPES) if (out[k]) out[k] *= 1 - 0.75 * closed;
    }
    return { visemes: out, level: level / wsum, emphasis, aligned: aligned / wsum > 0.5 };
  }
}

/** Model internals, for the calibration and benchmark tools. */
export const ALIGN_MODEL = { phoneLayout, loglik, prepareModel, FEATURES };
