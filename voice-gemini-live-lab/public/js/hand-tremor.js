// Hand tremor drawn over a video (Vidu mode). Vidu S2 renders the patient's reach and grasp but not a
// tremor: on the bench (scripts/vidu-bench), "trembling" in its motion prompt left the held cup moving
// 0.7-0.8 px RMS, about 0.5% of its height, far below anything visible. So the page adds it: MediaPipe's
// hand landmarker finds the patient's left hand (the hand on the picture's right), and a WebGL pass draws
// the video with a small oscillating shift around that hand and whatever it holds, fading to nothing a
// short way out, so the table and the other objects stay still.
//
// The shake is an action/postural tremor: it appears while the hand moves or holds something (from a
// handle_object pick-up until the put-down), not when the empty hand rests. Its frequency wanders around 5 Hz (4.5-6 Hz,
// the range of an older person's postural and post-stroke action tremor) and its size breathes slowly, so
// it does not look mechanical. Amplitude is set relative to the hand's size in the picture.

const WASM_BASE = '/vendor/mediapipe/wasm';
const VISION = '/vendor/mediapipe/vision_bundle.mjs';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const VERT = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = vec2((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
// shift the picture by u_off inside an ellipse around the hand, easing to zero at its edge
const FRAG = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D u_tex; uniform vec2 u_c; uniform vec2 u_r; uniform vec2 u_off;
void main() {
  float d = length((uv - u_c) / u_r);
  float w = 1.0 - smoothstep(0.55, 1.0, d);
  o = texture(u_tex, uv - u_off * w);
}`;

/**
 * The tremor waveform: two slightly detuned components per axis, frequency wandering 4.6-5.8 Hz
 * (f(t) = 5.2 + 0.6 sin(2π·0.11·t + φ)). The phase is the integral of f, not 2π·f(t)·t: the latter adds
 * t·f'(t) to the frequency, which grows with the page's uptime until the shake turns into noise.
 */
export function tremorOffset(t, seed = 0.37) {
  const ph = 2 * Math.PI * 5.2 * t - (0.6 / 0.11) * Math.cos(2 * Math.PI * 0.11 * t + seed * 7);
  const breathe = 0.75 + 0.25 * Math.sin(2 * Math.PI * 0.29 * t + seed * 3);
  const x = Math.sin(ph + seed) + 0.35 * Math.sin(1.93 * ph + seed * 5);
  const y = 0.8 * Math.sin(ph + 1.3 + seed) + 0.3 * Math.sin(2.11 * ph + seed * 2);
  return [x * breathe / 1.35, y * breathe / 1.1];
}

export class HandTremor {
  /**
   * video: the <video> showing the patient; canvas: a same-sized layer above it (same CSS as the video).
   * side: which side of the picture her trembling hand is on ('right' = her left hand).
   * strength: 0-3, scales the shake (1 = about 3% of the hand's height each way; the app default is 1.5).
   */
  constructor({ video, canvas, side = 'right', strength = 1, log = () => {} }) {
    Object.assign(this, { video, canvas, side, strength, log });
    this.region = null; // { cx, cy, rx, ry } in 0-1 picture coordinates
    this.seen = 0;
    this.level = 0; // 0-1, eased
    this.actionUntil = 0; // handle_object keeps it on for a while
    this.last = null; // previous landmarks (motion)
    this.history = [];
    this.running = false;
  }

  /** auto: false loads the tracker but leaves the frame-by-frame driving to step() (offline rendering, tests). */
  async start({ auto = true } = {}) {
    if (this.running) return;
    this.running = true;
    try {
      const { FilesetResolver, HandLandmarker } = await import(VISION);
      const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
      this.landmarker = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.4,
        minHandPresenceConfidence: 0.4,
        minTrackingConfidence: 0.4,
      });
    } catch (err) {
      this.log(`hand tremor off: the hand tracker did not load (${err.message})`);
      this.running = false;
      return;
    }
    this.initGl();
    if (auto) this.loop();
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    if (this.canvas) this.canvas.hidden = true;
  }

  /**
   * The patient handles an object (handle_object): she trembles from the reach until it is back on the table.
   * Holding something keeps the tremor on; after a put-down it fades once the lowering is done.
   */
  action(kind, now = performance.now()) {
    // Vidu starts a described movement ~4 s after it gets it (vidu.js MOTION_MS) and plays it as a clip: in the
    // app rehearsal she had the cup up ~4 s after the call and was back at rest ~9 s after it (vidu.js HOLD_MS).
    // So the shake runs from the reach to the end of that hold; a put-down while she still holds it extends it
    // through the lowering, a later one changes nothing (the object is already down).
    const LAG = 3500;
    if (kind === 'pick_up' || kind === 'hand_over' || kind === 'take_one') {
      this.holdFrom = now + LAG;
      this.holdTo = now + 10000;
      this.pickAt = now;
    } else if (kind === 'put_down') {
      if (now - (this.pickAt ?? -Infinity) < 7000) this.holdTo = Math.max(this.holdTo ?? 0, now + LAG + 3000);
    } else {
      this.actionFrom = now + LAG;
      this.actionUntil = now + LAG + 4000;
    }
  }

  initGl() {
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: false });
    this.gl = gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this.u = Object.fromEntries(['u_tex', 'u_c', 'u_r', 'u_off'].map((n) => [n, gl.getUniformLocation(prog, n)]));
  }

  loop() {
    if (!this.running) return;
    const v = this.video;
    // a video frame callback when frames are shown, else an animation frame; a timer catches either stalling
    // (frame callbacks stop in a hidden or background page)
    let fired = false;
    const go = () => {
      if (fired) return;
      fired = true;
      clearTimeout(this.timer);
      this.loop();
    };
    if (v.requestVideoFrameCallback) {
      if (this.rvfc != null) v.cancelVideoFrameCallback?.(this.rvfc);
      this.rvfc = v.requestVideoFrameCallback(go);
    } else requestAnimationFrame(go);
    this.timer = setTimeout(go, 80);
    if (v.readyState >= 2 && v.videoWidth) this.step(performance.now());
  }

  /** One frame: find the hand (at most every 70 ms) and draw. t: seconds for the shake's clock (default now). */
  step(now, t = now / 1000) {
    if (!this.lastDetect || now - this.lastDetect > 70 || now < this.lastDetect) {
      this.lastDetect = now;
      this.detect(now);
    }
    this.draw(now, t);
  }

  detect(now) {
    let res;
    try {
      res = this.landmarker.detectForVideo(this.video, now);
    } catch {
      return;
    }
    const hands = (res?.landmarks ?? []).map((lm) => {
      const xs = lm.map((p) => p.x), ys = lm.map((p) => p.y);
      return { lm, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), cx: xs.reduce((a, b) => a + b) / xs.length };
    }).filter((hd) => (this.side === 'right' ? hd.cx > 0.45 : hd.cx < 0.55));
    if (!hands.length) return;
    const hd = hands.sort((a, b) => (this.side === 'right' ? b.cx - a.cx : a.cx - b.cx))[0];
    const w = hd.x1 - hd.x0, h = hd.y1 - hd.y0;
    // the region: the hand plus the space above its fingers, where a held cup sits
    const target = { cx: (hd.x0 + hd.x1) / 2, cy: hd.y0 + h * 0.3, rx: Math.max(0.05, w * 1.25), ry: Math.max(0.08, h * 1.45) };
    const k = this.region ? 0.35 : 1;
    this.region = this.region ? Object.fromEntries(Object.entries(target).map(([key, val]) => [key, this.region[key] + (val - this.region[key]) * k])) : target;
    // moving (reaching, lowering) -> trembling; holding something is handled in draw(). Height in the picture
    // is no guide on its own: a hand resting at the back of the table sits higher than one at the front.
    // movement of the whole hand (the centre of its 21 landmarks: steadier than the wrist point, whose jitter at
    // rest, ~0.0055 per detection on the bench video, overlapped slow movement), smoothed; reaching runs ~0.013
    const c = { x: hd.cx, y: hd.lm.reduce((s, p) => s + p.y, 0) / hd.lm.length };
    const step = this.last ? Math.hypot(c.x - this.last.x, c.y - this.last.y) : 0;
    this.speed = (this.speed ?? 0) * 0.6 + step * 0.4; // per detection (~70 ms)
    this.last = c;
    this.handHeight = h;
    this.active = this.speed > 0.01;
    this.seen = now;
    // what it saw, for checking (video time, hand height in the picture, smoothed speed, shake level); the last ~3 minutes
    this.history.push([+this.video.currentTime.toFixed(2), +c.y.toFixed(3), +this.speed.toFixed(4), +this.level.toFixed(2)]);
    if (this.history.length > 2500) this.history.shift();
  }

  draw(now, t = now / 1000) {
    const gl = this.gl, v = this.video;
    if (this.canvas.width !== v.videoWidth || this.canvas.height !== v.videoHeight) {
      this.canvas.width = v.videoWidth;
      this.canvas.height = v.videoHeight;
      gl.viewport(0, 0, v.videoWidth, v.videoHeight);
    }
    const fresh = now - this.seen < 600;
    const holding = now >= (this.holdFrom ?? Infinity) && now < (this.holdTo ?? 0);
    const acting = now >= (this.actionFrom ?? Infinity) && now < (this.actionUntil ?? 0);
    const want = this.strength > 0 && this.region && fresh && (this.active || holding || acting) ? 1 : 0;
    this.level += (want - this.level) * (want > this.level ? 0.08 : 0.05);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v);
    const r = this.region ?? { cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.1 };
    const [ox, oy] = tremorOffset(t);
    // about 3% of the hand's height each way at strength 1, in picture units (~5 px at 720p): visible on the
    // stage without looking mechanical; 2% (measured 2 px RMS on the bench recording) was too faint to notice
    const amp = 0.03 * (this.handHeight ?? 0.12) * this.strength * this.level;
    gl.uniform1i(this.u.u_tex, 0);
    gl.uniform2f(this.u.u_c, r.cx, r.cy);
    gl.uniform2f(this.u.u_r, r.rx, r.ry);
    gl.uniform2f(this.u.u_off, ox * amp * (v.videoHeight / v.videoWidth), oy * amp);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.canvas.hidden = false;
  }
}
