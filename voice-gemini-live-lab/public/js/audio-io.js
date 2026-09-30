// Microphone capture (→ 16 kHz PCM base64) and model audio playback
// (24 kHz PCM base64 → speakers). Every scheduled chunk is handed to the lip-sync
// timeline with the time it will play; an AnalyserNode is kept for the fallback.

export function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export class MicStreamer {
  /**
   * @param {{ onChunk: (base64: string, rms: number) => void, onLevel: (rms: number) => void }} handlers
   */
  constructor({ onChunk, onLevel, onPcm }) {
    this.onChunk = onChunk;
    this.onLevel = onLevel;
    this.onPcm = onPcm; // every 40 ms chunk (16 kHz Int16), forwarded or not: the speaking-pace meter
    this.forwarding = false;
    this.ctx = null;
    this.stream = null;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url));
    const source = this.ctx.createMediaStreamSource(this.stream);
    // Anti-alias before the worklet's down-sampling to 16 kHz.
    const lowpass = new BiquadFilterNode(this.ctx, { type: 'lowpass', frequency: 7000, Q: 0.7 });
    const node = new AudioWorkletNode(this.ctx, 'pcm-capture');
    node.port.onmessage = ({ data }) => {
      this.onLevel?.(data.rms);
      this.onPcm?.(new Int16Array(data.pcm));
      if (this.forwarding) this.onChunk(bytesToBase64(new Uint8Array(data.pcm)), data.rms);
    };
    source.connect(lowpass).connect(node);
    // Keep the graph pulling without sending the mic to the speakers.
    const sink = new GainNode(this.ctx, { gain: 0 });
    node.connect(sink).connect(this.ctx.destination);
  }

  setForwarding(on) {
    this.forwarding = on;
  }

  stop() {
    this.forwarding = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.ctx = null;
    this.stream = null;
  }
}

export class PcmPlayer {
  /**
   * @param {{ onStart?: () => void, onEnd?: () => void, onChunk?: (samples: Float32Array, startTime: number, sampleRate: number) => void }} handlers
   */
  constructor({ onStart, onEnd, onChunk } = {}) {
    this.onStart = onStart;
    this.onEnd = onEnd;
    this.onChunk = onChunk;
    this.ctx = new AudioContext({ sampleRate: 24000 });
    this.output = new GainNode(this.ctx, { gain: 1 });
    this.analyser = new AnalyserNode(this.ctx, { fftSize: 1024, smoothingTimeConstant: 0.2 });
    this.output.connect(this.analyser).connect(this.ctx.destination);
    this.sources = new Set();
    this.nextTime = 0;
    this.playing = false;
    this.endTimer = null;
    this.lookahead = 0.15; // seconds between a burst's first chunk arriving and it playing
    this.held = null; // buffers waiting for release() (see hold())
  }

  resume() {
    return this.ctx.resume();
  }

  /** Queue one base64 chunk of 16-bit little-endian PCM. */
  enqueue(base64, sampleRate = 24000) {
    const bytes = base64ToBytes(base64);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = Math.floor(bytes.byteLength / 2);
    if (count === 0) return;
    const buffer = this.ctx.createBuffer(1, count, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < count; i++) channel[i] = view.getInt16(i * 2, true) / 0x8000;
    if (this.held) this.held.push(buffer);
    else this.schedule(buffer);
  }

  /** Queue float samples (used for the bundled sample speech). */
  enqueueSamples(samples, sampleRate = 24000) {
    if (!samples.length) return;
    const buffer = this.ctx.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);
    if (this.held) this.held.push(buffer);
    else this.schedule(buffer);
  }

  /**
   * Hold new audio instead of playing it, until release() or `maxMs` (lip sync
   * waits for the transcript this way). Does nothing while audio is playing.
   */
  hold(maxMs, onRelease) {
    if (this.held || this.nextTime > this.ctx.currentTime) return false;
    this.held = [];
    this.holdStart = performance.now();
    this.onRelease = onRelease;
    clearTimeout(this.holdTimer);
    this.holdTimer = setTimeout(() => this.release('timeout'), maxMs);
    return true;
  }

  release(reason = 'released') {
    clearTimeout(this.holdTimer);
    const held = this.held;
    if (!held) return;
    this.held = null;
    for (const buffer of held) this.schedule(buffer);
    this.onRelease?.(reason, performance.now() - this.holdStart);
    this.onRelease = null;
  }

  get holding() {
    return Boolean(this.held);
  }

  schedule(buffer) {
    const now = this.ctx.currentTime;
    // Jitter buffer at the start of a burst; it is also the lip sync's lookahead.
    if (this.nextTime < now + 0.01) this.nextTime = now + this.lookahead;
    const src = new AudioBufferSourceNode(this.ctx, { buffer });
    src.connect(this.output);
    src.start(this.nextTime);
    this.onChunk?.(buffer.getChannelData(0), this.nextTime, buffer.sampleRate);
    this.nextTime += buffer.duration;
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      if (this.sources.size === 0) this.scheduleEnd();
    };
    clearTimeout(this.endTimer);
    if (!this.playing) {
      this.playing = true;
      const delayMs = Math.max(0, (this.nextTime - buffer.duration - now) * 1000);
      setTimeout(() => this.playing && this.onStart?.(), delayMs);
    }
  }

  /** AudioContext time of the audio the listener is hearing now (output latency included). */
  heardTime() {
    const ctx = this.ctx;
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
      // the timestamp is refreshed once per audio callback; extrapolate between refreshes
      const since = ctx.state === 'running' ? Math.min(0.03, Math.max(0, (performance.now() - ts.performanceTime) / 1000)) : 0;
      return ts.contextTime + since;
    }
    return ctx.currentTime - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
  }

  scheduleEnd() {
    clearTimeout(this.endTimer);
    // Debounce so that network gaps between chunks don't flap the speaking state.
    this.endTimer = setTimeout(() => {
      if (this.sources.size === 0 && this.playing) {
        this.playing = false;
        this.onEnd?.();
      }
    }, 280);
  }

  /** Barge-in: drop everything queued. */
  flush() {
    clearTimeout(this.holdTimer);
    this.held = null;
    for (const src of this.sources) {
      src.onended = null;
      try {
        src.stop();
      } catch {}
    }
    this.sources.clear();
    this.nextTime = 0;
    clearTimeout(this.endTimer);
    if (this.playing) {
      this.playing = false;
      this.onEnd?.();
    }
  }

  /** Synthetic "babble" through the same analyser, for tuning lip sync offline. */
  playTestBabble(seconds = 3) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.05;
    const voice = new OscillatorNode(ctx, { type: 'sawtooth', frequency: 130 });
    const formant = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 900, Q: 1.2 });
    const env = new GainNode(ctx, { gain: 0 });
    voice.connect(formant).connect(env).connect(this.output);
    let t = t0;
    while (t < t0 + seconds) {
      const syllable = 0.12 + Math.random() * 0.16;
      const peak = 0.15 + Math.random() * 0.35;
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(peak, t + syllable * 0.3);
      env.gain.linearRampToValueAtTime(0.0001, t + syllable);
      formant.frequency.setValueAtTime(500 + Math.random() * 1800, t);
      voice.frequency.setValueAtTime(110 + Math.random() * 50, t);
      t += syllable + (Math.random() < 0.2 ? 0.25 : 0.03);
    }
    voice.start(t0);
    voice.stop(t + 0.05);
    this.playing = true;
    this.onStart?.();
    voice.onended = () => {
      this.playing = false;
      this.onEnd?.();
    };
  }
}

/**
 * Gemini Live's native-audio voice breaks at low temperatures: replies turn into a steady
 * tone or one word followed by long silence, while the transcript reads fine. Measured on
 * gemini-3.8-live (Ben, 15 replies per setting, 2026-10-26): 0.15 → 15 broken (7 of 8 with
 * spoken questions), 0.3 → 12, 0.5 → 13, 0.7 → 1, 1.0, 1.5 and the model default → 0.
 * At 2.0 the words themselves garble ("two, free, fou, fife"). Overrides stay in between.
 */
export const MIN_VOICE_TEMPERATURE = 1;
export const MAX_VOICE_TEMPERATURE = 1.5;

export function voiceTemperature(t) {
  const n = Number(t);
  return Number.isFinite(n) ? Math.min(MAX_VOICE_TEMPERATURE, Math.max(MIN_VOICE_TEMPERATURE, n)) : MIN_VOICE_TEMPERATURE;
}

/**
 * Spots a reply that has turned into one steady sound. Gemini sometimes sends that
 * ("aaaah" for 15-20 s while its transcript shows a short sentence). Speech changes
 * loudness by ~10 dB every 100 ms and pauses often; this sound changes by ~1 dB and
 * never pauses. push() returns true once `seconds` of it have played; `kind` then says
 * which sound it was.
 *
 * A steady sound can also be a hiss: a long "sss" or breath while the patient struggles to
 * start a word, which is realistic and usually followed by the word (13 Nov: three Vidu
 * replies were cut ~2.3 s into such a hiss, so the words after it never played). The two
 * differ in zero crossings: Gemini's broken tone is a 245-330 Hz hum (~500-660 crossings
 * per second) and voiced speech stays under ~1,500, while a hiss is noise, 3,000+ (an "s" is
 * 5,000-18,000; measured on Gemini replies and 300 GRID clips). A tone ('tone') is cut after
 * `seconds`; a hiss ('hiss') only once it has gone on for `hissSeconds`.
 */
export const HISS_CROSSINGS_PER_S = 2500;

export class DroneDetector {
  constructor({ seconds = 2.5, hissSeconds = 6, maxChangeDb = 3, sampleRate = 24000 } = {}) {
    this.windows = Math.round(seconds * 10);
    this.hissWindows = Math.max(this.windows, Math.round(hissSeconds * 10));
    this.maxChangeDb = maxChangeDb;
    this.kind = null;
    this.reset(sampleRate);
  }

  reset(sampleRate = this.rate) {
    this.rate = sampleRate;
    this.step = Math.round(sampleRate / 10);
    this.acc = 0;
    this.n = 0;
    this.crossings = 0;
    this.last = 0;
    this.db = [];
    this.zcr = [];
  }

  /** Over the last `count` 100 ms windows: steady (no pause, little change in level), and how many crossings per second (median). */
  steady(count) {
    if (this.db.length < count) return null;
    const db = this.db.slice(-count);
    if (db.some((d) => d < -40)) return null;
    let change = 0;
    for (let i = 1; i < db.length; i++) change += Math.abs(db[i] - db[i - 1]);
    if (change / (db.length - 1) >= this.maxChangeDb) return null;
    const z = this.zcr.slice(-count).sort((a, b) => a - b);
    return z[Math.floor(z.length / 2)];
  }

  /** @param {Int16Array} samples */
  push(samples) {
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const v = s / 32768;
      this.acc += v * v;
      if ((s >= 0) !== (this.last >= 0)) this.crossings++;
      this.last = s;
      if (++this.n === this.step) {
        this.db.push(10 * Math.log10(this.acc / this.n + 1e-12));
        this.zcr.push((this.crossings * this.rate) / this.n);
        if (this.db.length > this.hissWindows) {
          this.db.shift();
          this.zcr.shift();
        }
        this.acc = 0;
        this.n = 0;
        this.crossings = 0;
      }
    }
    const short = this.steady(this.windows);
    if (short == null) return false;
    if (short < HISS_CROSSINGS_PER_S) {
      this.kind = 'tone';
      return true;
    }
    const long = this.steady(this.hissWindows);
    if (long != null && long >= HISS_CROSSINGS_PER_S) {
      this.kind = 'hiss';
      return true;
    }
    return false;
  }
}

/**
 * Shortens long hisses inside a reply and keeps everything else. Gemini sometimes turns the start of
 * a word into seconds of hiss ("th... three" on 13 Nov: 4.7 s of hiss, "th", a pause, 5.3 s of hiss,
 * then "three"; "scissors": a 6.6 s hiss). A short hiss before a word is realistic struggle; a long one
 * sounds broken. Each run of hiss (noise: 2,500+ zero crossings a second, louder than -40 dBFS) plays
 * for at most `maxHissS`; the rest of that run is dropped (with a 5 ms fade), and the audio resumes
 * where the hiss ends, so the word after it is kept. A quiet gap up to `bridgeS` inside a run belongs
 * to it. Normal speech is untouched: an "s" lasts 0.1-0.3 s.
 *
 * Streaming, PCM16 mono: push(Int16Array) returns the samples to play (often the same ones).
 */
export class HissTrimmer {
  constructor({ maxHissS = 1.2, bridgeS = 0.25, sampleRate = 24000 } = {}) {
    this.frame = Math.round(sampleRate / 50); // 20 ms
    this.maxHiss = Math.round(maxHissS * 50);
    this.bridge = Math.round(bridgeS * 50);
    this.fade = Math.round(sampleRate * 0.005);
    this.rate = sampleRate;
    this.reset();
  }

  reset() {
    this.partial = new Int16Array(0);
    this.hissRun = 0; // hiss frames in the current run
    this.gap = 0; // quiet frames since the run's last hiss frame
    this.dropping = false;
    this.droppedSamples = 0;
  }

  /** @param {Int16Array} samples */
  push(samples) {
    let x = samples;
    if (this.partial.length) {
      x = new Int16Array(this.partial.length + samples.length);
      x.set(this.partial);
      x.set(samples, this.partial.length);
    }
    const whole = x.length - (x.length % this.frame);
    this.partial = x.slice(whole);
    const out = [];
    for (let off = 0; off < whole; off += this.frame) {
      const f = x.subarray(off, off + this.frame);
      const kind = this.classify(f);
      if (kind === 'hiss') {
        this.hissRun++;
        this.gap = 0;
      } else if (kind === 'quiet' && this.hissRun && this.gap < this.bridge) {
        this.gap++;
      } else {
        this.hissRun = 0;
        this.gap = 0;
      }
      const drop = this.hissRun > this.maxHiss || (this.dropping && this.hissRun > 0);
      if (drop) {
        if (!this.dropping && out.length) fadeOut(out[out.length - 1], this.fade);
        this.dropping = true;
        this.droppedSamples += f.length;
        continue;
      }
      const keep = Int16Array.from(f);
      if (this.dropping) fadeIn(keep, this.fade);
      this.dropping = false;
      out.push(keep);
    }
    if (out.length === 1) return out[0];
    const all = new Int16Array(out.reduce((n, f) => n + f.length, 0));
    let o = 0;
    for (const f of out) (all.set(f, o), (o += f.length));
    return all;
  }

  /** What is left at the end of a reply (less than one frame). */
  end() {
    const rest = this.dropping ? new Int16Array(0) : this.partial;
    this.reset();
    return rest;
  }

  classify(f) {
    let e = 0;
    let z = 0;
    for (let i = 0; i < f.length; i++) {
      const v = f[i] / 32768;
      e += v * v;
      if (i && (f[i] >= 0) !== (f[i - 1] >= 0)) z++;
    }
    if (10 * Math.log10(e / f.length + 1e-12) < -40) return 'quiet';
    return (z * this.rate) / f.length >= HISS_CROSSINGS_PER_S ? 'hiss' : 'sound';
  }
}

function fadeOut(f, n) {
  const m = Math.min(n, f.length);
  for (let i = 0; i < m; i++) f[f.length - 1 - i] = Math.round(f[f.length - 1 - i] * (i / m));
}

function fadeIn(f, n) {
  const m = Math.min(n, f.length);
  for (let i = 0; i < m; i++) f[i] = Math.round(f[i] * (i / m));
}

/**
 * Spots a reply whose audio goes quiet for too long after it has started (Gemini sometimes
 * says the first word and then sends seconds of near-silence while its transcript goes on).
 * push() returns true once `seconds` of continuous quiet follow speech.
 */
export class SilenceDetector {
  constructor({ seconds = 6, quietDb = -45, speechDb = -38, sampleRate = 24000 } = {}) {
    this.limit = Math.round(seconds * 10);
    this.quietDb = quietDb;
    this.speechDb = speechDb;
    this.step = Math.round(sampleRate / 10);
    this.acc = 0;
    this.n = 0;
    this.started = false;
    this.quiet = 0;
    this.samples = 0;
  }

  /** @param {Int16Array} samples */
  push(samples) {
    let hit = false;
    this.samples += samples.length;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i] / 32768;
      this.acc += v * v;
      if (++this.n === this.step) {
        const db = 10 * Math.log10(this.acc / this.n + 1e-12);
        if (db > this.speechDb) {
          this.started = true;
          this.quiet = 0;
        } else if (this.started && db < this.quietDb && ++this.quiet >= this.limit) hit = true;
        this.acc = 0;
        this.n = 0;
      }
    }
    return hit;
  }
}

/** Words of a reply for comparing transcripts: no fillers, no stutter fragments ("c...", "t-"), digits spelled out. */
const FILLER_WORDS = new Set(['uh', 'um', 'ah', 'er', 'erm', 'eh', 'ugh', 'oh', 'o', 'huh', 'hm', 'hmm', 'mm', 'pause', 'sound']);
// digits, and number words a transcriber often hears as their sound-alikes ("one, uh, too")
const DIGITS = { 0: 'zero', 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten', too: 'two', to: 'two', for: 'four', won: 'one', ate: 'eight' };
export function speechWords(text) {
  const w = String(text ?? '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b\w+-(?=\s|$)/g, ' ')
    .replace(/[^a-z0-9'\s]/g, ' ')
    .split(/\s+/)
    .filter((x) => x && !FILLER_WORDS.has(x) && !(x.length === 1 && !/[ai0-9]/.test(x)))
    .map((x) => DIGITS[x] ?? x);
  // a false start just before the full word ("ke... key", "do... doing") is one word, and so is an apraxic attempt at
  // it: a short distorted try with the word's first sound ("nuh... ni... knife", "suh... stroke"), which the avatar's
  // transcriber writes differently ("N- n- knife"). Right to left, so a chain of tries all belong to the word.
  const out = [];
  for (let i = w.length - 1; i >= 0; i--) {
    const x = w[i], next = out[0];
    // a try is a consonant plus a vowel sound ("nuh", "ni", "dau", "caw") or the word's first two sounds; a cut-off
    // cluster ("thr" of "three") is not a try at the next word
    const attempt = next && next.length > x.length && (next.startsWith(x) || (x.length <= 4 && firstSound(next) === x[0]
      && (/^[b-df-hj-np-tv-z](?:[aeiouyh]{0,2}|[aeiou]w)$/.test(x) || spoken(next).startsWith(x.slice(0, 2))))
      || (x.length <= 7 && skeleton(x).length >= 2 && (skeleton(next).endsWith(skeleton(x)) || skeleton(next).startsWith(skeleton(x)))));
    if (!attempt) out.unshift(x);
  }
  return out;
}

/** a word without a silent first letter ("knife" -> "nife", "write" -> "rite") */
function spoken(word) {
  return /^(kn|gn|wr|ps|pn)/.test(word) ? word.slice(1) : word;
}
const firstSound = (word) => spoken(word)[0];
/** a word's consonants as they sound, doubles merged: a distorted try and its word share them ("zzers", "scissors": srs) */
function skeleton(word) {
  return spoken(word).replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/z/g, 's').replace(/x/g, 'ks')
    .replace(/[aeiouy']/g, '').replace(/(.)\1+/g, '$1');
}

/** Edit distance, giving up past `max`. */
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/**
 * Same word, a cut-off start of it ("thr" ~ "three"), or the transcriber spelling it a little
 * differently ("tired" ~ "tiered" ~ "teared"): one letter off from 4 letters, two from 5.
 */
function sameWord(a, b) {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  if (n >= 2 && (a.startsWith(b) || b.startsWith(a))) return true;
  const max = n >= 5 ? 2 : n >= 4 ? 1 : 0;
  return max > 0 && /^[a-z']+$/.test(a + b) && editDistance(a, b, max) <= max;
}
function lcs(x, y) {
  const L = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) L[i][j] = sameWord(x[i - 1], y[j - 1]) ? L[i - 1][j - 1] + 1 : Math.max(L[i - 1][j], L[i][j - 1]);
  return L[x.length][y.length];
}

/** A compound one text writes whole and the other in parts ("grandkids" / "grand... kids") becomes the parts. */
function splitCompounds(words, other) {
  const pairs = new Map();
  for (let i = 0; i + 1 < other.length; i++) pairs.set(other[i] + other[i + 1], [other[i], other[i + 1]]);
  return words.flatMap((w) => (!other.includes(w) && pairs.get(w)) || [w]);
}

function wordLists(a, b) {
  let x = speechWords(a);
  let y = speechWords(b);
  y = splitCompounds(y, x);
  x = splitCompounds(x, y);
  return [x, y];
}

/** Share of words two texts have in common, in order (2·LCS / total words); 1 when both are empty. */
export function wordMatch(a, b) {
  const [x, y] = wordLists(a, b);
  if (!x.length && !y.length) return 1;
  return (2 * lcs(x, y)) / (x.length + y.length);
}

/** Share of the transcript's words that were actually spoken, in order (extra stutters in the speech don't count against it). */
export function transcriptRecall(transcript, spoken) {
  const [x, y] = wordLists(transcript, spoken);
  if (!x.length) return 1;
  return lcs(x, y) / x.length;
}

/** 16-bit mono PCM → WAV bytes. */
export function pcmToWav(int16, sampleRate) {
  const head = new DataView(new ArrayBuffer(44));
  const str = (o, s) => [...s].forEach((c, i) => head.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); head.setUint32(4, 36 + int16.byteLength, true); str(8, 'WAVEfmt '); head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 1, true);
  head.setUint32(24, sampleRate, true); head.setUint32(28, sampleRate * 2, true); head.setUint16(32, 2, true); head.setUint16(34, 16, true); str(36, 'data'); head.setUint32(40, int16.byteLength, true);
  const wav = new Uint8Array(44 + int16.byteLength);
  wav.set(new Uint8Array(head.buffer), 0);
  wav.set(new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength), 44);
  return wav;
}
