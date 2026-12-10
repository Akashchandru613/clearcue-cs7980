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
  constructor({ onChunk, onLevel }) {
    this.onChunk = onChunk;
    this.onLevel = onLevel;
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
 * Spots a reply that has turned into one steady sound. Gemini sometimes sends that
 * ("aaaah" for 15-20 s while its transcript shows a short sentence). Speech changes
 * loudness by ~10 dB every 100 ms and pauses often; this sound changes by ~1 dB and
 * never pauses. push() returns true once `seconds` of it have played.
 */
export class DroneDetector {
  constructor({ seconds = 2.5, maxChangeDb = 3, sampleRate = 24000 } = {}) {
    this.windows = Math.round(seconds * 10);
    this.maxChangeDb = maxChangeDb;
    this.reset(sampleRate);
  }

  reset(sampleRate = this.rate) {
    this.rate = sampleRate;
    this.step = Math.round(sampleRate / 10);
    this.acc = 0;
    this.n = 0;
    this.db = [];
  }

  /** @param {Int16Array} samples */
  push(samples) {
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i] / 32768;
      this.acc += v * v;
      if (++this.n === this.step) {
        this.db.push(10 * Math.log10(this.acc / this.n + 1e-12));
        if (this.db.length > this.windows) this.db.shift();
        this.acc = 0;
        this.n = 0;
      }
    }
    if (this.db.length < this.windows) return false;
    let change = 0;
    for (let i = 1; i < this.db.length; i++) change += Math.abs(this.db[i] - this.db[i - 1]);
    change /= this.db.length - 1;
    const quiet = this.db.some((d) => d < -40);
    return !quiet && change < this.maxChangeDb;
  }
}
