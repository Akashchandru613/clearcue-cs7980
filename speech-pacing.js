// Patient speech pacing: lengthens the pauses inside a reply, by an irregular amount each time, before the audio reaches
// the avatar. Gemini's voice shortens every "..." of a nonfluent patient to a brief, even gap (longest pause 0.5-0.9 s in
// 24 replies, 9 Nov), which an SLP-style listener heard as "metered word-by-word pacing"; real word-finding blocks are
// long and uneven. Only silence is added: the speech itself is not touched, so its words and the avatar's lips stay in step.
//
// Streaming, 24 kHz PCM16 mono: speech frames pass at once; a run of quiet frames is held until speech resumes, then sent
// on stretched (a pause of at least minPauseS times a random factor, at most maxPauseS). A reply's trailing quiet is not
// stretched, so the turn ends when it would have.

const FRAME = 240; // 10 ms at 24 kHz

export class SpeechPacer {
  /**
   * @param {object} o
   * @param {number[]} [o.stretch]   random factor range for each pause
   * @param {number} [o.minPauseS]   quiet shorter than this is part of the speech (a stop consonant, a breath)
   * @param {number} [o.maxPauseS]   no pause grows beyond this
   * @param {number} [o.quietDb]     a 10 ms frame below this level (dBFS) is quiet
   * @param {() => number} [o.random]
   */
  constructor({ stretch = [1.8, 3.2], minPauseS = 0.15, maxPauseS = 2.6, quietDb = -42, random = Math.random } = {}) {
    Object.assign(this, { stretch, minPauseS, maxPauseS, quietLevel: 10 ** (quietDb / 20), random });
    this.reset();
  }

  /** a new reply: nothing held, no partial frame */
  reset() {
    this.partial = Buffer.alloc(0);
    this.quiet = []; // held quiet frames
    this.spoken = false; // speech has started in this reply
    this.addedS = 0;
  }

  static level(frame) {
    let s = 0;
    for (let i = 0; i < frame.length; i += 2) { const v = frame.readInt16LE(i) / 32768; s += v * v; }
    return Math.sqrt(s / (frame.length / 2));
  }

  /** PCM in, PCM out (possibly empty: a pause is held until it ends) */
  push(pcm) {
    const out = [];
    let buf = this.partial.length ? Buffer.concat([this.partial, pcm]) : pcm;
    const whole = buf.length - (buf.length % (FRAME * 2));
    for (let i = 0; i < whole; i += FRAME * 2) {
      const frame = buf.subarray(i, i + FRAME * 2);
      if (SpeechPacer.level(frame) < this.quietLevel) {
        if (this.spoken) this.quiet.push(frame); else out.push(frame);
        continue;
      }
      if (this.quiet.length) out.push(this.release());
      this.spoken = true;
      out.push(frame);
    }
    this.partial = Buffer.from(buf.subarray(whole));
    return Buffer.concat(out);
  }

  /** the reply's audio has all arrived: what is still held, unstretched (its trailing quiet) */
  end() {
    const rest = Buffer.concat([...this.quiet, this.partial]);
    this.reset();
    return rest;
  }

  /** a held pause, stretched: the added time is faint noise at the pause's quietest level, in its middle, so its own
   *  edges (breath, the end of a sound) stay as they were. Looping the quiet frames instead repeats the breath noise in
   *  them, which a listener heard as "heavy panting". */
  release() {
    const frames = this.quiet; this.quiet = [];
    const s = (frames.length * FRAME) / 24000;
    if (s < this.minPauseS) return Buffer.concat(frames);
    const [lo, hi] = this.stretch;
    // a pause that is already longer than maxPauseS stays as it is (it is never shortened)
    const target = Math.max(s, Math.min(this.maxPauseS, s * (lo + (hi - lo) * this.random())));
    const extra = Math.max(0, Math.round(((target - s) * 24000) / FRAME));
    if (!extra) return Buffer.concat(frames);
    const floor = Math.min(10 ** (-60 / 20), ...frames.map((f) => SpeechPacer.level(f)));
    const fill = Buffer.alloc(extra * FRAME * 2);
    for (let i = 0; i < fill.length; i += 2) fill.writeInt16LE(Math.round((this.random() * 2 - 1) * floor * 1.7 * 32767), i);
    const mid = Math.floor(frames.length / 2);
    this.addedS += target - s;
    return Buffer.concat([...frames.slice(0, mid), fill, ...frames.slice(mid)]);
  }
}
