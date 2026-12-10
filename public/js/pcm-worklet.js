// AudioWorklet: converts the microphone stream to 16 kHz, 16-bit PCM chunks
// (the Live API input format) and reports a level for the meter / local VAD.

const TARGET_RATE = 16000;
const CHUNK_SAMPLES = 640; // 40 ms at 16 kHz

class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_RATE;
    this.t = 0; // fractional read position relative to the current block (may be in [-1, 0))
    this.prev = 0; // last sample of the previous block
    this.out = new Int16Array(CHUNK_SAMPLES);
    this.pos = 0;
    this.sumSquares = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input || input.length === 0) return true;

    let t = this.t;
    while (t < input.length - 1) {
      const i = Math.floor(t);
      const f = t - i;
      const a = i < 0 ? this.prev : input[i];
      const b = input[i + 1];
      const s = Math.max(-1, Math.min(1, a + (b - a) * f));
      this.out[this.pos++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      this.sumSquares += s * s;
      if (this.pos === CHUNK_SAMPLES) this.flush();
      t += this.ratio;
    }
    this.t = t - input.length;
    this.prev = input[input.length - 1];
    return true;
  }

  flush() {
    const rms = Math.sqrt(this.sumSquares / CHUNK_SAMPLES);
    const buffer = this.out.buffer;
    this.port.postMessage({ pcm: buffer, rms }, [buffer]);
    this.out = new Int16Array(CHUNK_SAMPLES);
    this.pos = 0;
    this.sumSquares = 0;
  }
}

registerProcessor('pcm-capture', PcmCapture);
