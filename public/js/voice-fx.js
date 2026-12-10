// A tired voice: Gemini's audio reshaped toward how fatigue sounds, before it reaches the avatar (which lip-
// syncs to whatever audio it is given, so the mouth follows). Fatigued and low-mood speech is lower and flatter
// in pitch, slower, quieter and less precisely articulated; Gemini's voice stays bright and crisp whatever the
// prompt asks (the SLP-style listener's standing complaint, 9 Nov: "articulation too crisp").
//
//   - slower and lower: the audio is played at 0.93x speed (at strength 1), which lowers the pitch ~1.3
//     semitones (Sulafat ~185-218 Hz -> ~172-203 Hz, still clearly female: Gacrux at 128 Hz sounded male)
//     and stretches the words ~7%
//   - less crisp: a high shelf cuts everything above ~3.5 kHz by 6 dB (the hiss of "s", the burst of "t")
//   - less energy: 2 dB quieter
// Streaming, 16-bit mono PCM in and out (24 kHz by default); push() may return more samples than it took.
//
// Checked on 6 real Maria replies (scripts/voice-bench, 23 Nov), rated blind twice each by an audio-only
// SLP-style listener (gemini-3.8-flash), 1-7: tiredness 4.2 as Gemini sent them, 4.6 at strength 1, 5.2 at
// 1.5 (more tired in 5 of 6 replies, one tie); naturalness 6.3 / 6.5 / 5.9; clarity 5.7 / 6.0 / 5.2; heard as
// processed 1/12, 0/12, 2/12. Pitch 210 -> 196 -> 189 Hz. The app's default is 1.5 (the patient should
// sound clearly tired); strength 1 is the more natural, subtler choice.

/** RBJ high-shelf biquad coefficients, normalised. */
function highShelf(freq, gainDb, rate) {
  const A = 10 ** (gainDb / 40);
  const w0 = (2 * Math.PI * freq) / rate;
  const cos = Math.cos(w0);
  const alpha = (Math.sin(w0) / 2) * Math.SQRT2; // shelf slope 1
  const sq = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 - (A - 1) * cos + sq;
  return {
    b0: (A * (A + 1 + (A - 1) * cos + sq)) / a0,
    b1: (-2 * A * (A - 1 + (A + 1) * cos)) / a0,
    b2: (A * (A + 1 + (A - 1) * cos - sq)) / a0,
    a1: (2 * (A - 1 - (A + 1) * cos)) / a0,
    a2: (A + 1 - (A - 1) * cos - sq) / a0,
  };
}

export class TiredVoice {
  /** strength: 0 (off) to 2; 1 = 0.93x speed, -6 dB above 3.5 kHz, -2 dB overall. */
  constructor({ strength = 1, sampleRate = 24000 } = {}) {
    this.sampleRate = sampleRate;
    this.setStrength(strength);
    this.reset();
  }

  setStrength(strength) {
    const s = Math.min(2, Math.max(0, Number(strength) || 0));
    this.strength = s;
    this.speed = 1 - 0.07 * s;
    this.gain = 10 ** ((-2 * s) / 20);
    this.k = highShelf(3500, -6 * s, this.sampleRate);
  }

  reset() {
    this.buf = new Float32Array([0]); // one sample of history before the read position
    this.pos = 1;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }

  /** Int16Array (or anything indexable) in, Int16Array out. */
  push(pcm) {
    if (this.strength === 0) return Int16Array.from(pcm);
    const buf = new Float32Array(this.buf.length + pcm.length);
    buf.set(this.buf);
    for (let i = 0; i < pcm.length; i++) buf[this.buf.length + i] = pcm[i];
    const out = [];
    let pos = this.pos;
    // Catmull-Rom interpolation at a step of `speed` input samples per output sample
    while (Math.floor(pos) + 2 < buf.length) {
      const i = Math.floor(pos), f = pos - i;
      const p0 = buf[i - 1], p1 = buf[i], p2 = buf[i + 1], p3 = buf[i + 2];
      out.push(p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0))));
      pos += this.speed;
    }
    const keep = Math.max(0, Math.floor(pos) - 1);
    this.buf = buf.slice(keep);
    this.pos = pos - keep;
    return this.shape(out);
  }

  /** The end of a reply: what is still held, then a fresh start for the next one. */
  end() {
    const rest = this.strength === 0 ? new Int16Array(0) : this.push(new Int16Array(3));
    this.reset();
    return rest;
  }

  shape(samples) {
    const { b0, b1, b2, a1, a2 } = this.k;
    const res = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      const y = b0 * x + b1 * this.x1 + b2 * this.x2 - a1 * this.y1 - a2 * this.y2;
      this.x2 = this.x1;
      this.x1 = x;
      this.y2 = this.y1;
      this.y1 = y;
      res[i] = Math.max(-32768, Math.min(32767, Math.round(y * this.gain)));
    }
    return res;
  }
}
