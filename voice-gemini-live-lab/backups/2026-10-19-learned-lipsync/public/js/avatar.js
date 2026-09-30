// Local, tunable 2D patient avatar.
//
// It follows the VOICE presentation lanes (see vault: "Avatar Speech and
// Emotion"): face expression from emotionCode, body motion from motionCode,
// lip sync from the playing audio, plus program-state presentation
// (processing / listening / speaking / idle). Every number is tunable.

export const EMOTIONS = [
  'Neutral',
  'Discomfort',
  'Positive / happy',
  'Pain',
  'Sadness',
  'Anger',
  'Speech frustration',
  'Processing',
  'Apologetic grimace',
  'Crying frustration',
];

export const MOTIONS = [
  'Neutral',
  'Confused',
  'Strong affirmative nod',
  'Agreement / clarification nod',
  'Listening / confirmation nod',
  'Minimal acknowledgment nod',
  'Head shake',
  'Frustrated head shake',
  'Tap table',
  'Struggling',
];

export const FACE_PARAMS = [
  { key: 'browInnerUp', label: 'Brow inner raise', min: 0, max: 1 },
  { key: 'browDown', label: 'Brow furrow', min: 0, max: 1 },
  { key: 'browOuterUp', label: 'Brow outer raise', min: 0, max: 1 },
  { key: 'eyeWide', label: 'Eyes wide', min: 0, max: 1 },
  { key: 'eyeSquint', label: 'Eye squint', min: 0, max: 1 },
  { key: 'smile', label: 'Frown ↔ smile', min: -1, max: 1 },
  { key: 'stretch', label: 'Grimace stretch', min: 0, max: 1 },
  { key: 'jawClench', label: 'Jaw clench', min: 0, max: 1 },
  { key: 'cheekRaise', label: 'Cheek raise', min: 0, max: 1 },
  { key: 'flush', label: 'Skin flush', min: 0, max: 1 },
  { key: 'tears', label: 'Tears', min: 0, max: 1 },
  { key: 'headTilt', label: 'Head tilt', min: -1, max: 1 },
  { key: 'headDrop', label: 'Head drop', min: -1, max: 1 },
  { key: 'gazeX', label: 'Gaze left ↔ right', min: -1, max: 1 },
  { key: 'gazeY', label: 'Gaze up ↔ down', min: -1, max: 1 },
];

export const DEFAULT_EMOTION_PRESETS = {
  0: {},
  1: { browInnerUp: 0.35, browDown: 0.3, eyeSquint: 0.2, smile: -0.25, stretch: 0.15, headTilt: 0.15 },
  2: { smile: 0.85, cheekRaise: 0.7, eyeSquint: 0.25, browOuterUp: 0.25 },
  3: { browInnerUp: 0.55, browDown: 0.75, eyeSquint: 0.75, smile: -0.3, stretch: 0.65, jawClench: 0.4, flush: 0.25, headDrop: 0.2 },
  4: { browInnerUp: 0.85, smile: -0.6, eyeSquint: 0.1, headDrop: 0.45, gazeY: 0.4 },
  5: { browDown: 1, eyeWide: 0.15, smile: -0.45, jawClench: 0.7, flush: 0.55 },
  6: { browDown: 0.6, browInnerUp: 0.35, stretch: 0.4, smile: -0.3, jawClench: 0.35, eyeSquint: 0.3, headTilt: -0.2 },
  7: { browInnerUp: 0.35, browDown: 0.3, eyeSquint: 0.2, gazeX: -0.55, gazeY: -0.6, headTilt: 0.25 },
  8: { stretch: 0.65, smile: 0.15, browInnerUp: 0.65, eyeSquint: 0.3, headDrop: 0.2, headTilt: 0.2 },
  9: { browInnerUp: 0.95, browDown: 0.45, eyeSquint: 0.65, smile: -0.8, stretch: 0.3, tears: 1, flush: 0.45, headDrop: 0.35 },
};

export const DEFAULT_TUNING = {
  appearance: {
    skin: '#d9a77f',
    hair: '#8a8a8a',
    hairStyle: 'receding',
    eyes: '#4b3a2a',
    shirt: '#4a6fa5',
    glasses: true,
    age: 0.65,
    backdrop: '#dde6ee',
  },
  lipSync: { gain: 2.2, gate: 0.012, attackMs: 35, releaseMs: 110, maxOpen: 0.85, visemes: true },
  blink: { perMinute: 16, durationMs: 150 },
  expression: { intensity: 1, transitionMs: 280, holdAfterTurnMs: 2500, processing: true, processingStrength: 0.7 },
  motion: { amplitude: 1, speed: 1, trigger: 'audio', idleSway: 0.5, breathing: 0.6, backchannel: true },
  emotions: structuredClone(DEFAULT_EMOTION_PRESETS),
};

export const HAIR_STYLES = { receding: 'Receding', short: 'Short', long: 'Long', bun: 'Bun', curly: 'Curly', none: 'None' };

// ---------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const bump = (p, rise = 0.2, fall = 0.3) => (p < rise ? p / rise : p > 1 - fall ? (1 - p) / fall : 1);
const wave = (p, cycles) => Math.sin(p * cycles * Math.PI * 2) * Math.sin(p * Math.PI);

function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(a, b, t) {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const c = (x, y) => Math.round(x + (y - x) * t).toString(16).padStart(2, '0');
  return `#${c(r1, r2)}${c(g1, g2)}${c(b1, b2)}`;
}

/** Motion clips: p ∈ [0,1] → additive pose. Mapping follows VOICE's original 0–9 motion contract. */
const MOTION_CLIPS = {
  1: { dur: 1.6, fn: (p) => ({ tilt: 13 * bump(p), face: { browInnerUp: 0.3 * bump(p), gazeY: -0.3 * bump(p) } }) },
  2: { dur: 1.2, fn: (p) => ({ pitch: 9 * wave(p, 3) }) },
  3: { dur: 1.0, fn: (p) => ({ pitch: 6 * wave(p, 2) }) },
  4: { dur: 1.4, fn: (p) => ({ pitch: 4 * wave(p, 1.5), tilt: 3 * bump(p) }) },
  5: { dur: 0.7, fn: (p) => ({ pitch: 2.6 * wave(p, 1) }) },
  6: { dur: 1.3, fn: (p) => ({ yaw: 9 * wave(p, 2.5) }) },
  7: { dur: 1.6, fn: (p) => ({ yaw: 13 * wave(p, 3.5), tilt: -3 * bump(p), face: { browDown: 0.45 * bump(p), jawClench: 0.3 * bump(p) } }) },
  8: { dur: 1.5, fn: (p) => ({ bodyY: 3.5 * Math.abs(Math.sin(p * 3 * Math.PI)) * bump(p, 0.1, 0.1), hand: bump(p, 0.15, 0.2), tap: Math.abs(Math.sin(p * 3 * Math.PI)) }) },
  9: {
    dur: 2.2,
    fn: (p) => {
      const e = bump(p, 0.25, 0.3);
      return {
        pitch: 6 * e,
        tilt: -8 * e + 1.6 * Math.sin(p * 22 * Math.PI) * e,
        face: { jawClench: 0.55 * e, browDown: 0.5 * e, eyeSquint: 0.45 * e, stretch: 0.25 * e },
      };
    },
  },
};

const HAIR_PATHS = {
  receding: [
    'M119 204 C 113 162, 122 132, 140 118 C 141 150, 137 178, 133 206 Z',
    'M281 204 C 287 162, 278 132, 260 118 C 259 150, 263 178, 267 206 Z',
    'M150 118 C 172 103, 228 103, 250 118 C 228 111, 172 111, 150 118 Z',
  ],
  short: ['M120 198 C 110 128, 150 90, 200 90 C 252 90, 292 126, 280 198 C 274 160, 262 140, 246 130 C 220 140, 176 140, 152 130 C 136 142, 125 164, 120 198 Z'],
  long: ['M118 198 C 112 124, 156 90, 200 90 C 246 90, 288 124, 282 198 C 268 150, 240 124, 200 122 C 168 124, 140 140, 118 198 Z'],
  bun: ['M120 192 C 114 128, 154 96, 200 96 C 246 96, 286 128, 280 192 C 270 150, 240 128, 200 128 C 160 128, 130 150, 120 192 Z'],
  curly: [],
  none: [],
};

function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.appendChild(node);
  return node;
}

export class LocalAvatar {
  constructor(container, tuning) {
    this.container = container;
    this.tuning = structuredClone(tuning ?? DEFAULT_TUNING);
    this.state = 'idle';
    this.emotion = { code: 0, intensity: 1 };
    this.previewPreset = null;
    this.motion = null;
    this.learnerSpeaking = false;
    this.analyser = null;
    this.timeData = null;
    this.freqData = null;
    this.cur = Object.fromEntries(FACE_PARAMS.map((p) => [p.key, 0]));
    this.mouthOpen = 0;
    this.viseme = { wide: 0, round: 0 };
    this.gaze = { x: 0, y: 0, tx: 0, ty: 0, next: 0 };
    this.blink = { start: -1, next: performance.now() + 1500 };
    this.nextBackchannel = 0;
    this.holdTimer = null;
    this.build();
    this.applyAppearance();
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  // ---- public API ---------------------------------------------------------

  setTuning(tuning) {
    this.tuning = structuredClone(tuning);
    this.applyAppearance();
  }

  /** Lip sync from a LipSyncTimeline, sampled at `clock()` (AudioContext time being heard). */
  setLipSync(timeline, clock, options = () => ({ leadMs: 40, audioDelayMs: 0 })) {
    this.lipTimeline = timeline;
    this.lipClock = clock;
    this.lipOptions = options;
  }

  setAnalyser(analyser) {
    this.analyser = analyser;
    this.timeData = analyser ? new Float32Array(analyser.fftSize) : null;
    this.freqData = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
  }

  /** 'idle' | 'listening' | 'thinking' | 'speaking' */
  setState(state) {
    this.state = state;
  }

  setLearnerSpeaking(on) {
    this.learnerSpeaking = on;
  }

  setEmotion(code, intensity = 1) {
    clearTimeout(this.holdTimer);
    this.emotion = { code: clamp(Math.round(code) || 0, 0, 9), intensity: clamp(Number(intensity) || 1, 0, 1.5) };
  }

  /** Return to neutral after the configured hold (VOICE restores idle presentation after playback). */
  releaseEmotion() {
    clearTimeout(this.holdTimer);
    const hold = this.tuning.expression.holdAfterTurnMs;
    if (hold < 0) return;
    this.holdTimer = setTimeout(() => (this.emotion = { code: 0, intensity: 1 }), hold);
  }

  /** Show an arbitrary preset (used by the preset editor); null to stop previewing. */
  preview(preset) {
    this.previewPreset = preset;
  }

  playMotion(code, amplitude = 1) {
    const clip = MOTION_CLIPS[code];
    if (!clip) return;
    this.motion = { code, clip, start: performance.now(), amplitude };
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.holdTimer);
    this.svg.remove();
  }

  // ---- construction ---------------------------------------------------------

  build() {
    const svg = el('svg', { viewBox: '0 0 400 480', class: 'avatar-svg', role: 'img', 'aria-label': 'Virtual patient avatar' });
    const defs = el('defs', {}, svg);
    const grad = el('radialGradient', { id: 'av-bg', cx: '50%', cy: '35%', r: '75%' }, defs);
    this.bgStop1 = el('stop', { offset: '0%' }, grad);
    this.bgStop2 = el('stop', { offset: '100%' }, grad);
    this.eyeClipL = el('ellipse', { cx: 166, cy: 196, rx: 15, ry: 9.5 }, el('clipPath', { id: 'av-eye-l' }, defs));
    this.eyeClipR = el('ellipse', { cx: 234, cy: 196, rx: 15, ry: 9.5 }, el('clipPath', { id: 'av-eye-r' }, defs));
    this.mouthClip = el('path', {}, el('clipPath', { id: 'av-mouth' }, defs));

    el('rect', { x: 0, y: 0, width: 400, height: 480, fill: 'url(#av-bg)' }, svg);

    // Body
    this.body = el('g', {}, svg);
    this.hairBack = el('path', { d: 'M114 200 C 104 110, 160 84, 200 84 C 240 84, 296 110, 286 200 L 298 336 C 262 352, 138 352, 102 336 Z' }, this.body);
    this.bunBack = el('circle', { cx: 200, cy: 88, r: 30 }, this.body);
    this.neck = el('path', { d: 'M172 290 L172 360 C 186 376, 214 376, 228 360 L228 290 Z' }, this.body);
    this.shirt = el('path', { d: 'M40 480 C 48 404, 118 370, 200 368 C 282 370, 352 404, 360 480 Z' }, this.body);
    this.collar = el('path', { d: 'M166 368 L200 410 L234 368', fill: 'none', 'stroke-width': 5, 'stroke-linejoin': 'round' }, this.body);

    // Head
    this.head = el('g', {}, svg);
    this.earL = el('ellipse', { cx: 121, cy: 212, rx: 13, ry: 22 }, this.head);
    this.earR = el('ellipse', { cx: 279, cy: 212, rx: 13, ry: 22 }, this.head);
    const faceD = 'M200 104 C 262 104, 284 150, 282 206 C 280 262, 252 306, 200 310 C 148 306, 120 262, 118 206 C 116 150, 138 104, 200 104 Z';
    this.face = el('path', { d: faceD }, this.head);
    this.faceFlush = el('path', { d: faceD, fill: '#d94b4b', opacity: 0 }, this.head);

    this.features = el('g', {}, this.head);
    const f = this.features;
    this.wrinkles = el('g', { fill: 'none', 'stroke-width': 1.6, 'stroke-linecap': 'round' }, f);
    for (const d of [
      'M168 140 Q200 133 232 140',
      'M174 151 Q200 146 226 151',
      'M178 240 Q169 256 176 272',
      'M222 240 Q231 256 224 272',
      'M152 210 Q166 216 180 210',
      'M220 210 Q234 216 248 210',
    ]) el('path', { d }, this.wrinkles);

    this.cheekL = el('ellipse', { cx: 152, cy: 240, rx: 18, ry: 11, fill: '#e2726f', opacity: 0.12 }, f);
    this.cheekR = el('ellipse', { cx: 248, cy: 240, rx: 18, ry: 11, fill: '#e2726f', opacity: 0.12 }, f);

    this.eyes = [this.buildEye(f, 166, 'av-eye-l', this.eyeClipL), this.buildEye(f, 234, 'av-eye-r', this.eyeClipR)];
    this.browL = el('path', { fill: 'none', 'stroke-width': 6.5, 'stroke-linecap': 'round' }, f);
    this.browR = el('path', { fill: 'none', 'stroke-width': 6.5, 'stroke-linecap': 'round' }, f);
    this.nose = el('path', { d: 'M198 202 C 196 220, 188 232, 190 240 C 194 247, 206 247, 210 240', fill: 'none', 'stroke-width': 2.6, 'stroke-linecap': 'round' }, f);

    this.mouthInner = el('path', { fill: '#4a1818' }, f);
    this.teeth = el('rect', { x: 170, y: 258, width: 60, height: 8, fill: '#f6f2ea', 'clip-path': 'url(#av-mouth)' }, f);
    this.lipUpper = el('path', { fill: 'none', 'stroke-width': 3.2, 'stroke-linecap': 'round' }, f);
    this.lipLower = el('path', { fill: 'none', 'stroke-width': 4.2, 'stroke-linecap': 'round' }, f);

    this.tearL = el('path', { d: 'M0 0 C -3 5, -4 9, 0 11 C 4 9, 3 5, 0 0 Z', fill: '#8ec5ff', opacity: 0 }, f);
    this.tearR = el('path', { d: 'M0 0 C -3 5, -4 9, 0 11 C 4 9, 3 5, 0 0 Z', fill: '#8ec5ff', opacity: 0 }, f);

    this.glasses = el('g', { fill: 'rgba(255,255,255,0.10)', 'stroke-width': 3, 'stroke-linejoin': 'round' }, f);
    el('rect', { x: 142, y: 178, width: 48, height: 34, rx: 11 }, this.glasses);
    el('rect', { x: 210, y: 178, width: 48, height: 34, rx: 11 }, this.glasses);
    el('path', { d: 'M190 192 Q200 186 210 192', fill: 'none' }, this.glasses);
    el('path', { d: 'M142 190 L124 186 M258 190 L276 186', fill: 'none' }, this.glasses);

    this.hairFront = el('g', {}, this.head);
    this.hairNodes = {};
    for (const [style, paths] of Object.entries(HAIR_PATHS)) {
      const g = el('g', {}, this.hairFront);
      paths.forEach((d) => el('path', { d }, g));
      if (style === 'curly') {
        for (let i = 0; i <= 12; i++) {
          const a = Math.PI + (i / 12) * Math.PI;
          el('circle', { cx: 200 + Math.cos(a) * 84, cy: 162 + Math.sin(a) * 64, r: 21 }, g);
        }
        for (let i = 0; i <= 6; i++) el('circle', { cx: 150 + i * 16.6, cy: 112 + Math.abs(i - 3) * 4, r: 20 }, g);
      }
      this.hairNodes[style] = g;
    }

    // Hand for "tap table"
    this.hand = el('g', {}, svg);
    this.handShape = el('path', { d: 'M286 0 h52 a16 16 0 0 1 16 16 v14 a12 12 0 0 1 -12 12 h-56 a16 16 0 0 1 -16 -16 v-10 a16 16 0 0 1 16 -16 Z M276 18 q-16 -2 -18 10 q2 10 18 8 Z' }, this.hand);

    this.svg = svg;
    this.container.replaceChildren(svg);
  }

  buildEye(parent, cx, clipId, clip) {
    const g = el('g', {}, parent);
    const sclera = el('ellipse', { cx, cy: 196, rx: 15, ry: 9.5, fill: '#fbfaf7' }, g);
    const irisGroup = el('g', { 'clip-path': `url(#${clipId})` }, g);
    const iris = el('circle', { cx, cy: 196, r: 6.8 }, irisGroup);
    const pupil = el('circle', { cx, cy: 196, r: 3, fill: '#151515' }, irisGroup);
    const glint = el('circle', { cx: cx + 2, cy: 194, r: 1.5, fill: '#ffffff' }, irisGroup);
    const lid = el('path', { fill: 'none', 'stroke-width': 2.6, 'stroke-linecap': 'round' }, g);
    return { cx, cy: 196, sclera, iris, pupil, glint, lid, clip };
  }

  applyAppearance() {
    const a = this.tuning.appearance;
    const skinShade = mix(a.skin, '#3a2418', 0.22);
    const line = mix(a.skin, '#2a1810', 0.45);
    const hairShade = mix(a.hair, '#1b1b1b', 0.35);
    this.bgStop1.setAttribute('stop-color', mix(a.backdrop, '#ffffff', 0.35));
    this.bgStop2.setAttribute('stop-color', a.backdrop);
    for (const n of [this.face, this.earL, this.earR]) n.setAttribute('fill', a.skin);
    this.neck.setAttribute('fill', skinShade);
    this.handShape.setAttribute('fill', a.skin);
    this.handShape.setAttribute('stroke', line);
    this.shirt.setAttribute('fill', a.shirt);
    this.collar.setAttribute('stroke', mix(a.shirt, '#ffffff', 0.35));
    this.wrinkles.setAttribute('stroke', line);
    this.wrinkles.setAttribute('opacity', (a.age * 0.55).toFixed(2));
    this.nose.setAttribute('stroke', line);
    for (const b of [this.browL, this.browR]) b.setAttribute('stroke', mix(a.hair, '#2a2a2a', 0.45));
    for (const e of this.eyes) {
      e.iris.setAttribute('fill', a.eyes);
      e.lid.setAttribute('stroke', line);
    }
    const lip = mix(a.skin, '#a8433f', 0.5);
    this.lipUpper.setAttribute('stroke', lip);
    this.lipLower.setAttribute('stroke', lip);
    this.glasses.setAttribute('stroke', '#2f3338');
    this.glasses.style.display = a.glasses ? '' : 'none';
    for (const [style, node] of Object.entries(this.hairNodes)) {
      node.style.display = style === a.hairStyle ? '' : 'none';
      node.setAttribute('fill', a.hair);
      node.setAttribute('stroke', hairShade);
      node.setAttribute('stroke-width', 1);
    }
    this.hairBack.style.display = a.hairStyle === 'long' ? '' : 'none';
    this.hairBack.setAttribute('fill', hairShade);
    this.bunBack.style.display = a.hairStyle === 'bun' ? '' : 'none';
    this.bunBack.setAttribute('fill', a.hair);
  }

  // ---- animation loop ---------------------------------------------------------

  tick(now) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const T = this.tuning;
    const t = now / 1000;

    // 1. Expression target: preset × intensity (+ state overlays)
    const target = Object.fromEntries(FACE_PARAMS.map((p) => [p.key, 0]));
    const preset = this.previewPreset ?? T.emotions[this.emotion.code] ?? {};
    const scale = this.previewPreset ? 1 : this.emotion.intensity * T.expression.intensity;
    for (const [k, v] of Object.entries(preset)) target[k] += v * scale;

    if (!this.previewPreset && this.state === 'thinking' && T.expression.processing) {
      const s = T.expression.processingStrength;
      target.browInnerUp += 0.25 * s;
      target.browDown += 0.3 * s;
      target.eyeSquint += 0.15 * s;
      target.headTilt += 0.25 * s;
      target.gazeX += -0.5 * s;
      target.gazeY += -0.55 * s;
    }
    if (this.state === 'listening' || this.learnerSpeaking) target.eyeWide += 0.12;

    const tau = Math.max(0.02, T.expression.transitionMs / 1000 / 3);
    const k = 1 - Math.exp(-dt / tau);
    for (const p of FACE_PARAMS) this.cur[p.key] += (target[p.key] - this.cur[p.key]) * k;

    // 2. Motion clip (additive, unsmoothed)
    let pose = { pitch: 0, yaw: 0, tilt: 0, bodyY: 0, hand: 0, tap: 0, face: {} };
    if (this.motion) {
      const elapsed = (now - this.motion.start) / 1000;
      const p = (elapsed * T.motion.speed) / this.motion.clip.dur;
      if (p >= 1) this.motion = null;
      else {
        const amp = T.motion.amplitude * this.motion.amplitude;
        const m = this.motion.clip.fn(p);
        pose = { ...pose, ...m, pitch: (m.pitch ?? 0) * amp, yaw: (m.yaw ?? 0) * amp, tilt: (m.tilt ?? 0) * amp, bodyY: (m.bodyY ?? 0) * amp, face: m.face ?? {} };
      }
    }

    // Backchannel nods while the learner talks
    if (T.motion.backchannel && this.learnerSpeaking && !this.motion && now > this.nextBackchannel) {
      if (this.nextBackchannel) this.playMotion(Math.random() < 0.6 ? 4 : 5, 0.6);
      this.nextBackchannel = now + 2500 + Math.random() * 2500;
    }
    if (!this.learnerSpeaking) this.nextBackchannel = 0;

    const face = { ...this.cur };
    for (const [key, v] of Object.entries(pose.face)) face[key] = (face[key] ?? 0) + v;

    // 3. Lip sync: the viseme timeline (analysed ahead of playback, aligned to the
    // transcript), or else the output analyser's loudness
    let open = 0;
    const o = this.lipTimeline && this.lipOptions ? this.lipOptions() : null;
    const sample = o ? this.lipTimeline.sample(this.lipClock() - o.audioDelayMs / 1000, { lead: o.leadMs / 1000 }) : null;
    if (sample) {
      const v = sample.visemes;
      const g = (k) => v[k] ?? 0;
      const opening = g('aa') + 0.8 * g('oh') + 0.6 * g('e') + 0.45 * g('ih') + 0.45 * g('ou') + 0.35 * g('ch') + 0.3 * (g('dd') + g('nn') + g('kk') + g('rr') + g('th')) + 0.2 * g('ss');
      open = clamp(opening, 0, 1) * (1 - 0.9 * Math.max(g('pp'), 0.7 * g('ff'))) * T.lipSync.maxOpen;
      const wide = g('e') + g('ih') + 0.6 * g('ss') + 0.4 * g('aa');
      const round = g('ou') + 0.8 * g('oh') + 0.7 * g('ch') + 0.4 * g('rr');
      const total = wide + round + 1e-3;
      this.viseme.wide += (wide / total - this.viseme.wide) * 0.4;
      this.viseme.round += (round / total - this.viseme.round) * 0.4;
    } else if (this.analyser) {
      this.analyser.getFloatTimeDomainData(this.timeData);
      let sum = 0;
      for (let i = 0; i < this.timeData.length; i++) sum += this.timeData[i] * this.timeData[i];
      const rms = Math.sqrt(sum / this.timeData.length);
      open = clamp((rms - T.lipSync.gate) * T.lipSync.gain * 3.5, 0, 1) * T.lipSync.maxOpen;
      if (T.lipSync.visemes && open > 0.02) {
        this.analyser.getByteFrequencyData(this.freqData);
        const binHz = this.analyser.context.sampleRate / this.analyser.fftSize;
        let num = 0;
        let den = 0;
        for (let i = Math.floor(250 / binHz); i < Math.min(this.freqData.length, 4000 / binHz); i++) {
          num += i * binHz * this.freqData[i];
          den += this.freqData[i];
        }
        const centroid = den ? num / den : 1200;
        const wide = clamp((centroid - 1100) / 1400, 0, 1);
        this.viseme.wide += (wide - this.viseme.wide) * 0.3;
        this.viseme.round += (1 - wide - this.viseme.round) * 0.3;
      }
    }
    const lipTau = sample ? (open > this.mouthOpen ? 0.02 : 0.035) : (open > this.mouthOpen ? T.lipSync.attackMs : T.lipSync.releaseMs) / 1000;
    this.mouthOpen += (open - this.mouthOpen) * (1 - Math.exp(-dt / Math.max(0.005, lipTau)));

    // 4. Blink scheduler (faster while processing, as in VOICE's processing presentation)
    const rate = T.blink.perMinute * (this.state === 'thinking' ? 1.6 : 1);
    let blinkFactor = 1;
    if (this.blink.start < 0 && now >= this.blink.next) this.blink.start = now;
    if (this.blink.start >= 0) {
      const p = (now - this.blink.start) / T.blink.durationMs;
      if (p >= 1) {
        this.blink.start = -1;
        const mean = 60000 / Math.max(1, rate);
        this.blink.next = now + Math.max(900, -Math.log(1 - Math.random()) * mean);
        if (Math.random() < 0.12) this.blink.next = now + 180; // occasional double blink
      } else blinkFactor = Math.abs(1 - 2 * p);
    }

    // 5. Gaze: small idle saccades, overridden by expression gaze
    if (now > this.gaze.next) {
      const roam = this.state === 'idle' ? 0.35 : 0.12;
      this.gaze.tx = (Math.random() * 2 - 1) * roam;
      this.gaze.ty = (Math.random() * 2 - 1) * roam * 0.6;
      this.gaze.next = now + 1200 + Math.random() * 2600;
    }
    this.gaze.x += (this.gaze.tx - this.gaze.x) * Math.min(1, dt * 18);
    this.gaze.y += (this.gaze.ty - this.gaze.y) * Math.min(1, dt * 18);

    // 6. Idle life: breathing + sway
    const breath = Math.sin((t * Math.PI * 2) / 4.2) * T.motion.breathing;
    const sway = T.motion.idleSway;
    const tilt = pose.tilt + face.headTilt * 10 + Math.sin(t * 0.37 * Math.PI * 2) * 1.6 * sway;
    const yaw = pose.yaw + Math.sin(t * 0.23 * Math.PI * 2 + 1) * 2 * sway;
    const pitch = pose.pitch + face.headDrop * 8 - breath * 1.2;

    this.render(face, { tilt, yaw, pitch, bodyY: pose.bodyY, breath, hand: pose.hand, tap: pose.tap }, blinkFactor, t);
    this.raf = requestAnimationFrame((ts) => this.tick(ts));
  }

  render(f, pose, blinkFactor, t) {
    this.body.setAttribute('transform', `translate(0 ${pose.bodyY.toFixed(2)}) translate(200 480) scale(1 ${(1 + 0.006 * pose.breath).toFixed(4)}) translate(-200 -480)`);
    this.head.setAttribute('transform', `translate(${(pose.yaw * 0.55).toFixed(2)} ${(pose.pitch * 0.7 + pose.bodyY).toFixed(2)}) rotate(${pose.tilt.toFixed(2)} 200 320)`);
    this.features.setAttribute('transform', `translate(${(pose.yaw * 0.45).toFixed(2)} ${(pose.pitch * 0.45).toFixed(2)})`);
    this.hairBack.setAttribute('transform', this.head.getAttribute('transform'));
    this.bunBack.setAttribute('transform', this.head.getAttribute('transform'));
    this.hand.setAttribute('transform', `translate(0 ${(500 - pose.hand * 68 + pose.tap * 10).toFixed(1)})`);

    // Eyes
    const openness = clamp(1 + 0.35 * f.eyeWide - 0.55 * f.eyeSquint - 0.18 * Math.max(0, f.cheekRaise), 0.06, 1.4) * blinkFactor;
    const ry = Math.max(0.4, 9.5 * openness);
    const gx = clamp(f.gazeX + this.gaze.x, -1, 1);
    const gy = clamp(f.gazeY + this.gaze.y, -1, 1);
    for (const e of this.eyes) {
      e.sclera.setAttribute('ry', ry.toFixed(2));
      e.clip.setAttribute('ry', ry.toFixed(2));
      const ix = e.cx + gx * 5.5;
      const iy = e.cy + gy * 3.2;
      e.iris.setAttribute('cx', ix.toFixed(2));
      e.iris.setAttribute('cy', iy.toFixed(2));
      e.pupil.setAttribute('cx', ix.toFixed(2));
      e.pupil.setAttribute('cy', iy.toFixed(2));
      e.glint.setAttribute('cx', (ix + 2).toFixed(2));
      e.glint.setAttribute('cy', (iy - 2).toFixed(2));
      e.lid.setAttribute('d', `M${e.cx - 15.5} ${e.cy} Q${e.cx} ${(e.cy - 2 * ry - 1).toFixed(2)} ${e.cx + 15.5} ${e.cy}`);
    }

    // Brows
    const lift = f.eyeWide * 3;
    const brow = (outerX, innerX, dir) => {
      const innerY = 168 - f.browInnerUp * 9 + f.browDown * 6 - lift;
      const outerY = 170 - f.browOuterUp * 8 + f.browDown * 1 - f.browInnerUp * 1 - lift;
      const ix = innerX + dir * f.browDown * 3;
      const midY = (innerY + outerY) / 2 - 5 - f.browOuterUp * 2 + f.browDown * 2;
      return `M${outerX} ${outerY.toFixed(2)} Q${((outerX + ix) / 2).toFixed(2)} ${midY.toFixed(2)} ${ix.toFixed(2)} ${innerY.toFixed(2)}`;
    };
    this.browL.setAttribute('d', brow(146, 184, 1));
    this.browR.setAttribute('d', brow(254, 216, -1));

    // Mouth
    const cx = 200;
    const cy = 268;
    const openAmt = this.mouthOpen;
    const halfW = 21 * (1 + 0.32 * f.stretch + 0.15 * Math.max(0, f.smile) + (this.viseme.wide * 0.14 - this.viseme.round * 0.24) * openAmt);
    const cornerY = cy - f.smile * 8 + f.stretch * 1.5;
    const lipOpen = (openAmt * 22 + f.stretch * 3) * (1 - 0.7 * clamp(f.jawClench, 0, 1));
    const upperMid = cy - 1.5 - lipOpen * 0.22 - f.stretch * 2;
    const lowerMid = cy + 1.5 + lipOpen * 0.78 + Math.max(0, f.smile) * 3 + f.stretch * 2.5;
    const uc = 2 * upperMid - cornerY;
    const lc = 2 * lowerMid - cornerY;
    const L = (cx - halfW).toFixed(2);
    const R = (cx + halfW).toFixed(2);
    const cY = cornerY.toFixed(2);
    const inner = `M${L} ${cY} Q${cx} ${uc.toFixed(2)} ${R} ${cY} Q${cx} ${lc.toFixed(2)} ${L} ${cY} Z`;
    this.mouthInner.setAttribute('d', inner);
    this.mouthClip.setAttribute('d', inner);
    this.teeth.setAttribute('x', L);
    this.teeth.setAttribute('width', (halfW * 2).toFixed(2));
    this.teeth.setAttribute('y', (upperMid - 2).toFixed(2));
    this.lipUpper.setAttribute('d', `M${L} ${cY} Q${cx} ${uc.toFixed(2)} ${R} ${cY}`);
    this.lipLower.setAttribute('d', `M${R} ${cY} Q${cx} ${lc.toFixed(2)} ${L} ${cY}`);

    // Skin effects
    const cheek = clamp(0.1 + f.cheekRaise * 0.25 + f.flush * 0.45, 0, 0.8);
    this.cheekL.setAttribute('opacity', cheek.toFixed(3));
    this.cheekR.setAttribute('opacity', cheek.toFixed(3));
    this.faceFlush.setAttribute('opacity', clamp(f.flush * 0.13, 0, 0.3).toFixed(3));

    const tear = clamp(f.tears, 0, 1);
    const slide = (t * 16) % 40;
    const tearOpacity = (tear * (1 - slide / 40)).toFixed(3);
    this.tearL.setAttribute('transform', `translate(172 ${(208 + slide).toFixed(1)})`);
    this.tearR.setAttribute('transform', `translate(228 ${(208 + ((slide + 18) % 40)).toFixed(1)})`);
    this.tearL.setAttribute('opacity', tearOpacity);
    this.tearR.setAttribute('opacity', (tear * (1 - ((slide + 18) % 40) / 40)).toFixed(3));
  }
}
