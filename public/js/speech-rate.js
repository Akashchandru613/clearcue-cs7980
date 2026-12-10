// How fast the student is speaking, from the microphone, while they speak: syllables per second of speech
// (the articulation rate: pauses are left out, so a slow speaker with short words is not counted as fast).
//
// Syllables are counted as vowel nuclei, the way de Jong & Wempe (2009) count them in Praat: the loudness of
// the voice band (300–2500 Hz) rises and falls once per syllable, so each peak that stands out from the dip
// before it, and is not too close to the previous one, is a syllable. Works on 16 kHz PCM (what the mic
// worklet sends every 40 ms) with no model and no network, so the prompt can appear mid-sentence.
//
// Measured against the GRID corpus (real speakers, word timings) and macOS voices at set speeds:
// scripts/speech-rate-bench.mjs.

const RATE = 16000;
const FRAME = 160; // 10 ms

/** RBJ biquad (direct form I), one per filter stage. */
function biquad(type, f0, q) {
  const w = (2 * Math.PI * f0) / RATE;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'highpass') [b0, b1, b2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  else [b0, b1, b2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
  const a0 = 1 + alpha;
  const c = [b0 / a0, b1 / a0, b2 / a0, (-2 * cos) / a0, (1 - alpha) / a0];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = c[0] * x + c[1] * x1 + c[2] * x2 - c[3] * y1 - c[4] * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

export class SpeechRateMeter {
  /**
   * windowSeconds: how much recent speech the live rate covers. prominenceDb: how far a peak must rise above
   * the dip before it. speechDb: how far above the background a frame must be to count as speech.
   */
  constructor({ windowSeconds = 3, prominenceDb = 1.5, speechDb = 13, minSpeechSeconds = 1.2, minGapFrames = 8, peakDb = 2, hangFrames = 12 } = {}) {
    // minGapFrames: peaks closer than this (10 ms frames) are one syllable; peakDb: how far above the speech
    // level a peak must reach; hangFrames: how long a drop in the voice still counts as speech (stop closures)
    Object.assign(this, { windowSeconds, prominenceDb, speechDb, minSpeechSeconds, minGapFrames, peakDb, hangFrames });
    this.hp = biquad('highpass', 300, 0.707);
    this.lp = biquad('lowpass', 2500, 0.707);
    this.acc = 0;
    this.n = 0;
    this.frame = 0; // frames processed
    this.floor = -70; // background level (dB), follows the quietest recent frames
    this.raw = []; // last few frame levels, for smoothing
    this.env = []; // smoothed levels: [prev2, prev1, current]
    this.dip = Infinity; // lowest smoothed level since the last peak
    this.lastPeak = -Infinity;
    this.lastPeakDb = -Infinity;
    this.hang = 0; // frames of "still speech" left after the voice drops (bridges stop closures inside words)
    this.recent = []; // per speech frame: { f, peak } — the rolling window
    this.total = { syllables: 0, speechFrames: 0 };
  }

  /** Feed 16 kHz samples (Int16Array from the worklet, or Float32Array in -1..1). */
  push(samples) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let i = 0; i < samples.length; i++) {
      const y = this.lp(this.hp(samples[i] * scale));
      this.acc += y * y;
      if (++this.n === FRAME) {
        this.onFrame(10 * Math.log10(this.acc / FRAME + 1e-10));
        this.acc = 0;
        this.n = 0;
      }
    }
  }

  onFrame(db) {
    this.frame++;
    // background: drops at once to a quieter frame, rises slowly (0.5 dB/s) so speech does not lift it
    this.floor = Math.max(-65, db < this.floor ? db : this.floor + 0.005);
    this.raw.push(db);
    if (this.raw.length > 5) this.raw.shift();
    const smooth = this.raw.reduce((s, x, i) => s + x * [1, 2, 3, 2, 1][i + 5 - this.raw.length], 0) / [1, 2, 3, 2, 1].slice(5 - this.raw.length).reduce((a, b) => a + b, 0);
    this.env.push(smooth);
    if (this.env.length > 3) this.env.shift();

    const speaking = smooth > this.floor + this.speechDb;
    if (speaking) this.hang = this.hangFrames;
    else if (this.hang > 0) this.hang--;
    const inSpeech = speaking || this.hang > 0;

    // a peak one frame back: higher than both neighbours, standing out from the dip before it
    let peak = false;
    if (this.env.length === 3) {
      const [a, b, c] = this.env;
      this.dip = Math.min(this.dip, b);
      if (b >= a && b > c && b > this.floor + this.speechDb + this.peakDb && b - this.dip >= this.prominenceDb) {
        const f = this.frame - 1;
        if (f - this.lastPeak >= this.minGapFrames) {
          peak = true;
          this.lastPeak = f;
          this.lastPeakDb = b;
          this.dip = b;
        } else if (b > this.lastPeakDb) {
          // two peaks in one syllable: keep the louder one's height, count once
          this.lastPeakDb = b;
          this.dip = b;
        }
      }
    }
    if (inSpeech) {
      this.total.speechFrames++;
      this.recent.push({ f: this.frame, peak });
    } else if (peak && this.recent.length) {
      this.recent.at(-1).peak = true; // a peak right at the end of the speech
    }
    if (peak) this.total.syllables++;
    const keep = (this.windowSeconds * 1000) / 10;
    while (this.recent.length > keep) this.recent.shift();
    // speech that is long gone (over 6 s of silence ago) no longer counts as "now"
    while (this.recent.length && this.frame - this.recent[0].f > 600) this.recent.shift();
  }

  /** Syllables per second over the recent speech, or null while there is too little of it. */
  get rate() {
    const seconds = this.recent.length / 100;
    if (seconds < this.minSpeechSeconds) return null;
    return this.recent.reduce((n, x) => n + (x.peak ? 1 : 0), 0) / seconds;
  }

  get speechSeconds() {
    return this.recent.length / 100;
  }

  /** Whole-recording numbers (for the benchmark and per-turn evidence). */
  summary() {
    const seconds = this.total.speechFrames / 100;
    return { syllables: this.total.syllables, speechSeconds: seconds, rate: seconds ? this.total.syllables / seconds : null };
  }

  /** Start a new count (a new turn) without forgetting the background level. */
  resetCounts() {
    this.recent = [];
    this.total = { syllables: 0, speechFrames: 0 };
  }
}

/** The rate of a whole 16 kHz recording (Float32Array or Int16Array). */
export function measureRate(samples, opts) {
  const m = new SpeechRateMeter(opts);
  for (let i = 0; i < samples.length; i += 640) m.push(samples.subarray(i, i + 640));
  return m.summary();
}

/**
 * When to say "Try speaking a little more slowly": the rate over the last 5 s of the student's speech stays at
 * or above the threshold for half a second, then not again for a while. Chosen on 7 macOS voices
 * time-stretched to exact speeds (scripts/speech-rate-bench.mjs). At 4.6 syllables/s it prompts none of them
 * at 100, 130 or 160 words per minute, 2 of 7 at 190, 5 of 7 at 220 and all at 260; at 4.2 it prompts all from
 * 190 up but 1 of 7 at the slower speeds; at 5.0, 6 of 7 at 260 and few below.
 */
export class PaceCoach {
  constructor({ threshold = 4.6, windowSeconds = 5, sustainSeconds = 0.5, cooldownSeconds = 20 } = {}) {
    Object.assign(this, { threshold, sustainSeconds, cooldownSeconds });
    this.meter = new SpeechRateMeter({ windowSeconds, minSpeechSeconds: Math.min(windowSeconds, 2.5) });
    this.above = 0;
    this.lastPrompt = -Infinity;
    this.t = 0; // seconds of audio seen
  }

  /**
   * Feed a mic chunk. learnerSpeaking: false while the patient talks (her voice can reach the mic on
   * speakers), so only the student is measured. Returns { rate } when the prompt should show, else null.
   */
  push(samples, { learnerSpeaking = true } = {}) {
    this.t += samples.length / RATE;
    if (!learnerSpeaking) {
      this.above = 0;
      return null;
    }
    const before = this.meter.total.speechFrames;
    this.meter.push(samples);
    const rate = this.meter.rate;
    if (rate == null || rate < this.threshold) {
      this.above = 0;
      return null;
    }
    if (this.meter.total.speechFrames > before) this.above += samples.length / RATE;
    if (this.above < this.sustainSeconds || this.t - this.lastPrompt < this.cooldownSeconds) return null;
    this.lastPrompt = this.t;
    this.above = 0;
    return { rate };
  }

  get rate() {
    return this.meter.rate;
  }
}
