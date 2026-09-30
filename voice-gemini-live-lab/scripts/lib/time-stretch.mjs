// Time-stretch speech without changing its pitch (WSOLA: waveform-similarity overlap-add), for test speech
// at exact speeds. macOS voices will not speak slower than about 160 words per minute, so slow test speech
// is a normal voice stretched: factor 1.6 makes 190 words per minute into 119, syllables and pauses alike.
export function timeStretch(input, factor, rate = 16000) {
  const frame = Math.round(rate * 0.03); // 30 ms windows
  const hopOut = Math.round(frame / 2);
  const hopIn = hopOut / factor;
  const search = Math.round(rate * 0.008); // look ±8 ms for the best-matching piece
  const win = new Float32Array(frame).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frame));
  const outLen = Math.ceil(input.length * factor) + frame;
  const out = new Float32Array(outLen);
  const norm = new Float32Array(outLen);
  let prev = 0; // where the last piece came from in the input
  for (let k = 0; k * hopOut + frame < outLen; k++) {
    const target = Math.round(k * hopIn);
    let best = target;
    if (k > 0) {
      // the piece that continues the last one most naturally: correlate with what follows the previous piece
      let bestScore = -Infinity;
      const ref = prev + hopOut;
      for (let d = -search; d <= search; d++) {
        const p = target + d;
        if (p < 0 || p + frame >= input.length || ref + frame >= input.length) continue;
        let s = 0;
        for (let i = 0; i < frame; i += 2) s += input[p + i] * input[ref + i];
        if (s > bestScore) {
          bestScore = s;
          best = p;
        }
      }
    }
    if (best + frame >= input.length) break;
    const o = k * hopOut;
    for (let i = 0; i < frame; i++) {
      out[o + i] += input[best + i] * win[i];
      norm[o + i] += win[i];
    }
    prev = best;
  }
  for (let i = 0; i < outLen; i++) if (norm[i] > 1e-3) out[i] /= norm[i];
  return out.subarray(0, Math.round(input.length * factor));
}
