// 3D patient avatar (three.js).
//
// Loads a Microsoft Rocketbox character (FBX with 52 ARKit blendshapes + 15
// Oculus visemes) or any GLB that uses ARKit blendshape names, and drives it
// through the VOICE presentation lanes:
//   emotionCode 0–9  → facial expression (ARKit blendshape presets)
//   motionCode 0–9   → head / neck / shoulder motion clips
//   playing audio    → visemes (lip sync) + speech-linked head and brow motion
//   program state    → processing, listening, speaking and idle presentation
// The public API matches LocalAvatar (avatar.js) so the app can swap them.

import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { predictMouth, MouthRetarget } from './mouth-motion.js';

export const ARKIT = [
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'cheekPuff', 'cheekSquintLeft',
  'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight',
  'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight', 'eyeWideLeft',
  'eyeWideRight', 'jawForward', 'jawLeft', 'jawOpen', 'jawRight', 'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight',
  'mouthFrownLeft', 'mouthFrownRight', 'mouthFunnel', 'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight',
  'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower',
  'mouthShrugUpper', 'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight', 'mouthUpperUpLeft',
  'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut',
];
const ARKIT_SET = new Set(ARKIT);
export const VISEMES = ['sil', 'pp', 'ff', 'th', 'dd', 'kk', 'ch', 'ss', 'nn', 'rr', 'aa', 'e', 'ih', 'oh', 'ou'];
const VISEME_ALIASES = { i: 'ih', o: 'oh', u: 'ou', sil: 'sil', silence: 'sil' };

/** Shapes grouped for the expression editor. "*" = left/right pair. */
export const SHAPE_GROUPS = [
  ['Brows', ['browInnerUp', 'browDown*', 'browOuterUp*']],
  ['Eyes', ['eyeWide*', 'eyeSquint*', 'eyeBlink*', 'eyeLookUp*', 'eyeLookDown*']],
  ['Cheeks and nose', ['cheekSquint*', 'cheekPuff', 'noseSneer*']],
  ['Mouth', ['mouthSmile*', 'mouthFrown*', 'mouthStretch*', 'mouthPress*', 'mouthDimple*', 'mouthUpperUp*', 'mouthLowerDown*', 'mouthPucker', 'mouthFunnel', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper', 'mouthLeft', 'mouthRight', 'mouthClose']],
  ['Jaw', ['jawOpen', 'jawForward', 'jawLeft', 'jawRight']],
];

export const CHARACTERS = {
  ben: { id: 'ben', label: 'Ben · older man', kind: 'rocketbox', model: 'Male_Adult_03', sex: 'male' },
  maria: { id: 'maria', label: 'Maria · woman in her 50s', kind: 'rocketbox', model: 'Female_Adult_02', sex: 'female' },
};

// ---------------------------------------------------------------------------
// Expression presets. Keys ending in "*" apply to both sides.
//
// "rocketbox": FACS action-unit combinations (Rocketbox models carry AU_* shapes,
// which read much more clearly than their ARKit shapes), tuned against renders
// of both characters with scripts/visual-test.mjs:
//   positive = AU6+AU12+AU25 (Duchenne smile)   sadness = AU1+AU4+AU15+AU17
//   anger    = AU4+AU5+AU7+AU23+AU24            pain    = AU4+AU6/7+AU9/10+AU43 (PSPI)
// "arkit": fallback for uploaded GLB models that only have ARKit names.

const ROCKETBOX_EXPRESSIONS = {
  0: {},
  1: { AU_04_BrowLowerer: 0.45, AU_01_InnerBrowRaiser: 0.25, AU_07_LidTightener: 0.45, AU_24_LipPressor: 0.55, AU_15_LipCornerDepressor: 0.3, AU_09_NoseWrinkler: 0.15 },
  2: { AU_06_CheekRaiser: 1, AU_12_LipCornerPuller: 1.1, AU_25_LipsPart: 0.35, 'browOuterUp*': 0.1 },
  3: { AU_04_BrowLowerer: 0.8, AU_06_CheekRaiser: 0.7, AU_07_LidTightener: 0.8, AU_09_NoseWrinkler: 0.6, AU_10_UpperLipRaiser: 0.5, AU_41_LidDroop: 0.3, AU_20_LipStretcher: 0.5, AU_25_LipsPart: 0.25 },
  4: { AU_01_InnerBrowRaiser: 1, AU_04_BrowLowerer: 0.35, AU_15_LipCornerDepressor: 0.9, AU_17_ChinRaiser: 0.5, AU_41_LidDroop: 0.25, AU_64_EyesDown: 0.25 },
  5: { AU_04_BrowLowerer: 1, AU_05_UpperLidRaiser: 0.45, AU_07_LidTightener: 0.5, AU_23_LipTightener: 0.7, AU_24_LipPressor: 0.6, AU_09_NoseWrinkler: 0.35, AU_17_ChinRaiser: 0.3 },
  6: { AU_04_BrowLowerer: 0.75, AU_01_InnerBrowRaiser: 0.4, AU_07_LidTightener: 0.55, AU_24_LipPressor: 0.7, AU_17_ChinRaiser: 0.5, AU_20_LipStretcher: 0.3, AU_23_LipTightener: 0.3 },
  7: { AU_01_InnerBrowRaiser: 0.3, AU_02_L_OuterBrowRaiser: 0.5, AU_04_BrowLowerer: 0.25, AU_63_EyesUp: 0.5, AU_61_EyesTurnLeft: 0.4, AU_24_LipPressor: 0.35, AU_28_LipSuck: 0.2, mouthLeft: 0.2 },
  8: { AU_12_LipCornerPuller: 0.5, AU_20_LipStretcher: 0.7, AU_01_InnerBrowRaiser: 0.7, AU_24_LipPressor: 0.4, AU_64_EyesDown: 0.3, AU_06_CheekRaiser: 0.3 },
  9: { AU_01_InnerBrowRaiser: 1, AU_04_BrowLowerer: 0.7, AU_06_CheekRaiser: 0.7, AU_07_LidTightener: 0.6, AU_15_LipCornerDepressor: 1, AU_17_ChinRaiser: 0.5, AU_20_LipStretcher: 0.55, AU_25_LipsPart: 0.4, AU_41_LidDroop: 0.3 },
};

const ARKIT_EXPRESSIONS = {
  0: {},
  1: { 'browInnerUp': 0.5, 'browDown*': 0.45, 'eyeSquint*': 0.4, 'mouthPress*': 0.55, 'mouthFrown*': 0.35, 'noseSneer*': 0.25, 'mouthShrugUpper': 0.2, 'mouthStretch*': 0.15 },
  2: { 'mouthSmile*': 1, 'cheekSquint*': 0.75, 'eyeSquint*': 0.42, 'mouthDimple*': 0.45, 'browOuterUp*': 0.18, 'mouthUpperUp*': 0.22, 'jawOpen': 0.04 },
  3: { 'browDown*': 0.6, 'browInnerUp': 0.55, 'eyeSquint*': 0.7, 'eyeBlink*': 0.22, 'noseSneer*': 0.45, 'cheekSquint*': 0.45, 'mouthStretch*': 0.45, 'mouthUpperUp*': 0.32, 'mouthFrown*': 0.18, 'jawOpen': 0.06 },
  4: { 'browInnerUp': 1, 'browDown*': 0.15, 'mouthFrown*': 0.75, 'mouthShrugLower': 0.45, 'mouthPress*': 0.2, 'eyeLookDown*': 0.25, 'eyeBlink*': 0.16, 'eyeSquint*': 0.1 },
  5: { 'browDown*': 1, 'eyeSquint*': 0.5, 'eyeWide*': 0.25, 'noseSneer*': 0.65, 'mouthPress*': 0.7, 'mouthFrown*': 0.45, 'jawForward': 0.12, 'mouthRollLower': 0.15, 'mouthUpperUp*': 0.15 },
  6: { 'browDown*': 0.7, 'browInnerUp': 0.6, 'eyeSquint*': 0.5, 'mouthPress*': 0.65, 'mouthStretch*': 0.4, 'mouthRollLower': 0.3, 'noseSneer*': 0.3, 'mouthFrown*': 0.3, 'jawForward': 0.06 },
  7: { 'browInnerUp': 0.45, 'browDownLeft': 0.45, 'browOuterUpRight': 0.35, 'eyeSquintLeft': 0.3, 'eyeLookUp*': 0.5, 'eyeLookOutLeft': 0.4, 'eyeLookInRight': 0.4, 'mouthPressLeft': 0.4, 'mouthLeft': 0.25, 'mouthRollLower': 0.2 },
  8: { 'mouthStretch*': 0.65, 'mouthSmile*': 0.3, 'browInnerUp': 0.8, 'eyeSquint*': 0.35, 'mouthPress*': 0.45, 'mouthDimple*': 0.35, 'mouthShrugUpper': 0.15, 'mouthUpperUp*': 0.1 },
  9: { 'browInnerUp': 1, 'browDown*': 0.4, 'eyeSquint*': 0.7, 'eyeBlink*': 0.22, 'mouthFrown*': 0.85, 'mouthStretch*': 0.45, 'mouthLowerDown*': 0.35, 'mouthShrugLower': 0.3, 'cheekSquint*': 0.45, 'noseSneer*': 0.3, 'jawOpen': 0.1 },
};

export const DEFAULT_EXPRESSIONS_3D = { rocketbox: ROCKETBOX_EXPRESSIONS, arkit: ARKIT_EXPRESSIONS };

/** Whole-head pose that belongs to an expression (degrees): pitch + = chin down, tilt + = toward the patient's left. */
const EXPRESSION_POSE = {
  3: { pitch: 4, tilt: -3 },
  4: { pitch: 7, tilt: 2 },
  6: { pitch: 2, tilt: -2 },
  7: { pitch: -3, tilt: 5, yaw: 4 },
  8: { pitch: 3, tilt: 4 },
  9: { pitch: 8, tilt: -2 },
};

// Learned mouth motion: shapes that open the mouth (they give way to lip contacts;
// the puckerer stays, as lips push forward while pressed for p/b/m).
const LEARNED_OPENING = ['AU_26_JawDrop', 'AU_25_LipsPart', 'AU_16_LowerLipDepressor', 'AU_22_LipFunneler'];

// Shapes whose weight is a lip contact, not an opening: not scaled by “max mouth opening”.
const CLOSING_VISEMES = new Set(['pp', 'ff', 'th', 'ss', 'ch']);

export const DEFAULT_TUNING_3D = {
  framing: 'bust',
  lighting: 'clinic',
  backdrop: '#cfd8df',
  // transcript … waitForTranscriptMs drive the lip-sync timeline (lipsync.js), shared with the 2D avatar;
  // gain, gate, attack and release only apply to the audio-level fallback (e.g. the babble test).
  // mouth: 'learned' = motion learned from real speakers (mouth-motion.js) on the FACS mouth shapes; 'visemes' = the model's 15 visemes
  lipSync: { mouth: 'learned', articulation: 1, transcript: true, leadMs: 40, audioDelayMs: 0, lookaheadMs: 150, waitForTranscriptMs: 2000, gain: 2.4, gate: 0.01, attackMs: 30, releaseMs: 95, maxOpen: 0.9, jawBoost: 0.25 },
  blink: { perMinute: 15, durationMs: 160 },
  expression: { intensity: 1, transitionMs: 300, holdAfterTurnMs: 2500, processing: true, processingStrength: 0.75, speechAnimation: 0.6 },
  motion: { amplitude: 1, speed: 1, trigger: 'audio', idleSway: 0.6, breathing: 0.7, backchannel: true },
  gaze: { eyeContact: 0.75 },
  emotions: structuredClone(DEFAULT_EXPRESSIONS_3D),
};

/** Expand "*" keys into Left/Right ARKit names. */
export function expandPreset(preset = {}) {
  const out = {};
  for (const [key, value] of Object.entries(preset)) {
    if (key.endsWith('*')) {
      const base = key.slice(0, -1);
      out[`${base}Left`] = value;
      out[`${base}Right`] = value;
    } else out[key] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Motion clips (degrees / normalised units), keyed by VOICE motionCode.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const bump = (p, rise = 0.2, fall = 0.3) => (p < rise ? p / rise : p > 1 - fall ? (1 - p) / fall : 1);
const wave = (p, cycles) => Math.sin(p * cycles * Math.PI * 2) * Math.sin(p * Math.PI);
const ease = (p) => p * p * (3 - 2 * p);

const MOTION_CLIPS = {
  1: { dur: 1.7, fn: (p) => ({ tilt: 10 * ease(bump(p)), yaw: 3 * bump(p), shrug: 0.5 * bump(p, 0.25, 0.35), face: { browInnerUp: 0.25 * bump(p), browOuterUpLeft: 0.2 * bump(p) } }) },
  2: { dur: 1.25, fn: (p) => ({ pitch: 9 * wave(p, 3) }) },
  3: { dur: 1.05, fn: (p) => ({ pitch: 6 * wave(p, 2) }) },
  4: { dur: 1.5, fn: (p) => ({ pitch: 4.2 * wave(p, 1.5), tilt: 2.5 * bump(p) }) },
  5: { dur: 0.75, fn: (p) => ({ pitch: 2.8 * wave(p, 1) }) },
  6: { dur: 1.35, fn: (p) => ({ yaw: 12 * wave(p, 2.5) }) },
  7: { dur: 1.7, fn: (p) => ({ yaw: 14 * wave(p, 3.5), tilt: -3 * bump(p), face: { browDownLeft: 0.4 * bump(p), browDownRight: 0.4 * bump(p), mouthPressLeft: 0.3 * bump(p), mouthPressRight: 0.3 * bump(p) } }) },
  8: { dur: 1.5, fn: (p) => ({ bob: Math.abs(Math.sin(p * 3 * Math.PI)) * bump(p, 0.1, 0.1), pitch: 2 * Math.abs(Math.sin(p * 3 * Math.PI)) * bump(p, 0.1, 0.1) }) },
  9: {
    dur: 2.3,
    fn: (p) => {
      const e = bump(p, 0.25, 0.3);
      return {
        pitch: 6 * e,
        tilt: -7 * e + 1.4 * Math.sin(p * 22 * Math.PI) * e,
        face: { browDownLeft: 0.45 * e, browDownRight: 0.45 * e, eyeSquintLeft: 0.4 * e, eyeSquintRight: 0.4 * e, mouthPressLeft: 0.45 * e, mouthPressRight: 0.45 * e, jawForward: 0.15 * e },
      };
    },
  },
};

// ---------------------------------------------------------------------------

/** Upper bound for preset weights; up to 1.5 lets mild Rocketbox shapes read clearly without breaking the mesh. */
const MAX_WEIGHT = 1.5;

export function canonicalMorph(raw) {
  const s = String(raw).split('.').pop().trim();
  // Rocketbox extras (FACS action units, HeadBox, Vive SRanipal) keep their own names.
  if (/^(AU|HB|SR)_\d+_\w+$/.test(s)) return s;
  let m = /^AK_\d+_([A-Za-z]+)$/.exec(s);
  if (m) return m[1][0].toLowerCase() + m[1].slice(1);
  m = /VI_\d+_([A-Za-z]+)$/i.exec(s) || /^viseme_([A-Za-z]+)$/i.exec(s);
  if (m) {
    const v = m[1].toLowerCase();
    return `viseme_${VISEME_ALIASES[v] ?? v}`;
  }
  if (ARKIT_SET.has(s)) return s;
  const lc = s[0].toLowerCase() + s.slice(1);
  return ARKIT_SET.has(lc) ? lc : null;
}

// three.js sanitises bone names ("Bip01 L UpperArm" → "Bip01_L_UpperArm"), so allow spaces or underscores.
const BONE_PATTERNS = {
  head: /(^|[\W_])head$/i,
  neck: /(^|[\W_])neck$/i,
  spine1: /spine1$/i,
  spine2: /spine2$/i,
  spine: /spine$/i,
  leftEye: /(l[ _]?eye|lefteye|eye_?l)$/i,
  rightEye: /(r[ _]?eye|righteye|eye_?r)$/i,
  leftClavicle: /(l[ _]clavicle|leftshoulder|shoulder_?l)$/i,
  rightClavicle: /(r[ _]clavicle|rightshoulder|shoulder_?r)$/i,
  leftUpperArm: /(l[ _]upperarm|leftarm|upperarm_?l)$/i,
  rightUpperArm: /(r[ _]upperarm|rightarm|upperarm_?r)$/i,
  leftForearm: /(l[ _]forearm|leftforearm|lowerarm_?l)$/i,
  rightForearm: /(r[ _]forearm|rightforearm|lowerarm_?r)$/i,
  leftHand: /(l[ _]hand|lefthand|hand_?l)$/i,
  rightHand: /(r[ _]hand|righthand|hand_?r)$/i,
};

async function loadImage(url) {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  await img.decode();
  return img;
}

/** Specular map → roughness map (bright specular = smooth skin), on a canvas. */
function roughnessFromSpecular(img, lo = 0.42, hi = 0.82) {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const spec = (px[i] + px[i + 1] + px[i + 2]) / 765;
    const r = Math.round((hi - (hi - lo) * spec) * 255);
    px[i] = px[i + 1] = px[i + 2] = r;
  }
  ctx.putImageData(data, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

export class Avatar3D {
  constructor(container, tuning = DEFAULT_TUNING_3D, { preserveDrawingBuffer = false, still = false } = {}) {
    this.container = container;
    this.tuning = structuredClone(tuning);
    this.still = still; // tests: no random blinks, saccades, sway or breathing
    this.snapNext = false;
    this.forcedVisemes = null;
    this.state = 'idle';
    this.emotion = { code: 0, intensity: 1 };
    this.previewWeights = null;
    this.manualWeights = null;
    this.motion = null;
    this.learnerSpeaking = false;
    this.analyser = null;
    this.shapeNames = [...ARKIT];
    this.cur = Object.fromEntries(ARKIT.map((k) => [k, 0]));
    this.visemeCur = Object.fromEntries(VISEMES.map((k) => [k, 0]));
    this.audio = { level: 0, prev: 0, onset: 0, emphasis: 0 };
    this.gaze = { x: 0, y: 0, tx: 0, ty: 0, next: 0 };
    this.blink = { start: -1, next: performance.now() + 1500 };
    this.nextBackchannel = 0;
    this.holdTimer = null;
    this.paused = false;
    this.ready = false;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.className = 'avatar3d-canvas';
    this.renderer = renderer;
    container.replaceChildren(renderer.domElement);

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.45;
    this.camera = new THREE.PerspectiveCamera(20, 1, 1, 5000);
    this.setupLights();
    this.applyBackdrop();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  // ---- loading ---------------------------------------------------------------

  /** spec: { kind: 'rocketbox', model } | { kind: 'glb', url } */
  async load(spec) {
    this.ready = false;
    if (this.model) {
      this.scene.remove(this.model);
      this.model.traverse((o) => o.geometry?.dispose());
    }
    const root = spec.kind === 'glb' ? await this.loadGlb(spec.url) : await this.loadRocketbox(spec.model);
    this.spec = spec;
    this.model = root;
    this.scene.add(root);
    this.indexRig();
    this.poseArms();
    this.captureRest();
    this.frame();
    this.ready = true;
    return this.info();
  }

  async loadRocketbox(name) {
    const base = `/models/rocketbox/${name}/`;
    const res = await fetch(`${base}manifest.json`);
    if (!res.ok) throw new Error(`The 3D model files for ${name} are not installed. In the app folder run: npm run fetch-models`);
    const manifest = await res.json();
    this.manifest = manifest;
    const manager = new THREE.LoadingManager();
    // The FBX references 3ds Max TGA paths; textures are applied below instead.
    const placeholder = new THREE.Texture();
    manager.addHandler(/\.tga$/i, { load: () => placeholder, setPath() { return this; }, setCrossOrigin() { return this; } });
    const fbx = await new FBXLoader(manager).loadAsync(`${base}${manifest.model}`);

    const files = Object.values(manifest.textures);
    const pick = (part, kind) => files.find((t) => t.kind === kind && t.file.toLowerCase().includes(part));
    const loader = new THREE.TextureLoader();
    const tex = async (entry, srgb) => {
      if (!entry) return null;
      const t = await loader.loadAsync(`${base}${entry.file}`);
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = 8;
      return t;
    };
    const [headColor, headNormal, bodyColor, bodyNormal, opacity, headSpecImg, bodySpecImg] = await Promise.all([
      tex(pick('head', 'color'), true),
      tex(pick('head', 'normal'), false),
      tex(pick('body', 'color'), true),
      tex(pick('body', 'normal'), false),
      tex(files.find((t) => t.kind === 'opacity'), true),
      pick('head', 'specular') ? loadImage(`${base}${pick('head', 'specular').file}`) : null,
      pick('body', 'specular') ? loadImage(`${base}${pick('body', 'specular').file}`) : null,
    ]);
    this.textures = { headColor, headNormal, bodyColor, bodyNormal, opacity };
    this.headColorUrl = headColor ? `${base}${pick('head', 'color').file}` : null;

    const skin = (map, normalMap, specImg) =>
      new THREE.MeshPhysicalMaterial({
        map,
        normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: specImg ? roughnessFromSpecular(specImg) : null,
        roughness: 1,
        metalness: 0,
        sheen: 0.25,
        sheenRoughness: 0.8,
        sheenColor: new THREE.Color('#ffd9c8'),
        specularIntensity: 0.45,
      });
    const headMat = skin(headColor, headNormal, headSpecImg);
    const bodyMat = new THREE.MeshStandardMaterial({ map: bodyColor, normalMap: bodyNormal, roughnessMap: bodySpecImg ? roughnessFromSpecular(bodySpecImg, 0.55, 0.95) : null, roughness: 1, metalness: 0 });
    const hairMat = new THREE.MeshStandardMaterial({ map: opacity, alphaTest: 0.35, alphaToCoverage: true, transparent: false, side: THREE.DoubleSide, roughness: 0.55, metalness: 0 });
    this.materials = { head: headMat, body: bodyMat, hair: hairMat };

    // Rocketbox meshes carry one material per part (f002_body / f002_head / f002_opacity);
    // the mesh name itself may contain "opacity", so it is only a fallback.
    const pickMaterial = (orig, mesh) => {
      const n = (orig?.name || mesh.name).toLowerCase();
      if (n.includes('opacity') || n.includes('hair') || n.includes('lash')) return hairMat;
      if (n.includes('head') || n.includes('face') || n.includes('eye') || n.includes('teeth')) return headMat;
      return bodyMat;
    };
    this.meshInfo = [];
    fbx.traverse((o) => {
      if (!o.isMesh) return;
      const before = Array.isArray(o.material) ? o.material.map((m) => m.name) : [o.material?.name];
      o.material = Array.isArray(o.material) ? o.material.map((m) => pickMaterial(m, o)) : pickMaterial(o.material, o);
      o.frustumCulled = false;
      o.castShadow = o.receiveShadow = false;
      this.meshInfo.push({ name: o.name, materials: before, morphs: o.morphTargetInfluences?.length ?? 0, vertices: o.geometry.attributes.position.count });
    });
    return fbx;
  }

  async loadGlb(url) {
    const gltf = await new GLTFLoader().loadAsync(url);
    this.manifest = null;
    this.meshInfo = [];
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      o.frustumCulled = false;
      this.meshInfo.push({ name: o.name, materials: [o.material?.name], morphs: o.morphTargetInfluences?.length ?? 0, vertices: o.geometry.attributes.position.count });
    });
    return gltf.scene;
  }

  indexRig() {
    this.morphMeshes = [];
    this.availableShapes = new Set();
    this.model.traverse((o) => {
      if (!o.isMesh || !o.morphTargetDictionary) return;
      const map = {};
      for (const [raw, index] of Object.entries(o.morphTargetDictionary)) {
        const name = canonicalMorph(raw);
        if (name && !(name in map)) {
          map[name] = index;
          this.availableShapes.add(name);
        }
      }
      if (Object.keys(map).length) this.morphMeshes.push({ mesh: o, map });
    });
    this.hasVisemes = VISEMES.filter((v) => this.availableShapes.has(`viseme_${v}`)).length >= 8;
    // Expression channels = ARKit plus any extra named sets the model carries (Rocketbox FACS etc.)
    this.extraShapes = [...this.availableShapes].filter((n) => !ARKIT_SET.has(n) && !n.startsWith('viseme_')).sort();
    this.shapeNames = [...ARKIT, ...this.extraShapes];
    this.rigFamily = this.availableShapes.has('AU_12_LipCornerPuller') ? 'rocketbox' : 'arkit';
    // learned mouth motion needs the Rocketbox FACS mouth shapes (photo characters use a Rocketbox body)
    this.retarget = this.rigFamily === 'rocketbox' ? new MouthRetarget(this.spec?.model === 'Male_Adult_03' ? 'ben' : 'maria') : null;
    this.mouthW = {};
    this.cur = Object.fromEntries(this.shapeNames.map((k) => [k, 0]));

    this.bones = {};
    const all = [];
    this.model.traverse((o) => o.isBone && all.push(o));
    for (const [key, re] of Object.entries(BONE_PATTERNS)) {
      this.bones[key] = all.find((b) => re.test(b.name.trim())) ?? null;
    }
    // "spine" should not match spine1/spine2
    if (this.bones.spine && /spine\d$/i.test(this.bones.spine.name)) this.bones.spine = all.find((b) => /spine$/i.test(b.name.trim())) ?? null;
    this.boneCount = all.length;

    // Orientation from the skeleton: up = world Y, forward = from head toward the eyes.
    this.model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.model);
    this.height = box.max.y - box.min.y;
    this.groundY = box.min.y;
    const headPos = this.worldPos(this.bones.head) ?? new THREE.Vector3(0, box.max.y - this.height * 0.07, 0);
    this.headPos = headPos;
    let forward = new THREE.Vector3(0, 0, 1);
    if (this.bones.leftEye && this.bones.rightEye) {
      const mid = this.worldPos(this.bones.leftEye).add(this.worldPos(this.bones.rightEye)).multiplyScalar(0.5);
      this.eyePos = mid.clone();
      const f = mid.sub(headPos);
      f.y = 0;
      if (f.lengthSq() > 1e-6) forward = f.normalize();
    }
    this.forward = forward;
    this.up = new THREE.Vector3(0, 1, 0);
    this.right = new THREE.Vector3().crossVectors(this.forward, this.up).normalize(); // patient's left in screen-right terms
  }

  worldPos(obj) {
    if (!obj) return null;
    obj.updateWorldMatrix(true, false);
    return new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld);
  }

  /** Rotate a bone so the direction to its child points along `target` (world space). */
  aimBone(bone, child, target) {
    if (!bone || !child) return;
    bone.updateWorldMatrix(true, true);
    const from = this.worldPos(child).sub(this.worldPos(bone)).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(from, target.clone().normalize());
    const worldQ = bone.getWorldQuaternion(new THREE.Quaternion());
    const parentQ = bone.parent.getWorldQuaternion(new THREE.Quaternion());
    bone.quaternion.copy(parentQ.invert().multiply(q).multiply(worldQ));
    bone.updateWorldMatrix(false, true);
  }

  poseArms() {
    const b = this.bones;
    const down = this.up.clone().negate();
    for (const side of ['left', 'right']) {
      const upper = b[`${side}UpperArm`];
      const fore = b[`${side}Forearm`];
      const hand = b[`${side}Hand`];
      if (!upper || !fore) continue;
      const outward = this.worldPos(upper).sub(this.headPos);
      outward.y = 0;
      outward.projectOnPlane(this.forward).normalize();
      this.aimBone(upper, fore, down.clone().multiplyScalar(0.97).addScaledVector(outward, 0.2).addScaledVector(this.forward, 0.06));
      if (hand) this.aimBone(fore, hand, down.clone().multiplyScalar(0.72).addScaledVector(this.forward, 0.68).addScaledVector(outward, -0.08));
    }
  }

  captureRest() {
    this.rest = new Map();
    for (const key of ['head', 'neck', 'spine', 'spine1', 'spine2', 'leftClavicle', 'rightClavicle', 'leftEye', 'rightEye']) {
      const bone = this.bones[key];
      if (bone) this.rest.set(key, { bone, q: bone.quaternion.clone(), p: bone.position.clone() });
    }
  }

  // ---- framing, lights, backdrop ----------------------------------------------

  frame() {
    if (!this.model) return;
    const H = this.height;
    const presets = {
      closeup: { center: 0.008, height: 0.15 },
      bust: { center: -0.04, height: 0.27 },
      upper: { center: -0.12, height: 0.46 },
    };
    const f = presets[this.tuning.framing] ?? presets.bust;
    const focus = (this.eyePos ?? this.headPos).clone().addScaledVector(this.up, f.center * H);
    const aspect = this.camera.aspect || 1;
    // Portrait stages are narrower than tall: widen the view a little so the shoulders still fit.
    const visible = f.height * H * (aspect < 1 ? Math.min(1.25, 0.55 + 0.45 / Math.max(aspect, 0.6)) : 1);
    const dist = visible / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.camera.position.copy(focus).addScaledVector(this.forward, dist).addScaledVector(this.up, H * 0.012);
    this.camera.near = dist * 0.1;
    this.camera.far = dist * 10;
    this.camera.lookAt(focus);
    this.camera.updateProjectionMatrix();
    this.placeLights(focus, dist);
  }

  setupLights() {
    this.lights = {
      hemi: new THREE.HemisphereLight('#fff6ee', '#3a332e', 0.55),
      key: new THREE.DirectionalLight('#fff1e2', 2.3),
      fill: new THREE.DirectionalLight('#dfe9ff', 0.75),
      rim: new THREE.DirectionalLight('#ffffff', 1.4),
    };
    for (const l of Object.values(this.lights)) this.scene.add(l);
    for (const k of ['key', 'fill', 'rim']) this.scene.add(this.lights[k].target);
  }

  placeLights(focus, dist) {
    if (!this.forward) return;
    const L = this.lights;
    const side = this.right;
    const preset = this.tuning.lighting;
    const at = (v, s, u, f) => v.copy(focus).addScaledVector(side, s * dist).addScaledVector(this.up, u * dist).addScaledVector(this.forward, f * dist);
    at(L.key.position, -0.7, 0.75, 1.0);
    at(L.fill.position, 0.9, 0.15, 0.9);
    at(L.rim.position, 0.4, 0.9, -1.2);
    for (const k of ['key', 'fill', 'rim']) L[k].target.position.copy(focus);
    const levels = { clinic: [2.3, 0.75, 1.4, 0.55], soft: [1.6, 1.1, 0.8, 0.8], dramatic: [3.0, 0.3, 2.0, 0.35] }[preset] ?? [2.3, 0.75, 1.4, 0.55];
    [L.key.intensity, L.fill.intensity, L.rim.intensity, L.hemi.intensity] = levels;
  }

  applyBackdrop() {
    const c = this.tuning.backdrop || '#cfd8df';
    this.container.style.background = `radial-gradient(circle at 50% 32%, color-mix(in srgb, ${c} 70%, white), ${c} 60%, color-mix(in srgb, ${c} 75%, black))`;
  }

  resize() {
    const w = this.container.clientWidth || 400;
    const h = this.container.clientHeight || 480;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.frame();
  }

  // ---- public API (same shape as LocalAvatar) --------------------------------

  setTuning(tuning) {
    const prev = this.tuning;
    this.tuning = structuredClone(tuning);
    if (prev.framing !== tuning.framing || prev.lighting !== tuning.lighting) this.frame();
    if (prev.backdrop !== tuning.backdrop) this.applyBackdrop();
  }

  /** Lip sync from a LipSyncTimeline, sampled at `clock()` (AudioContext time being heard). */
  setLipSync(timeline, clock) {
    this.lipTimeline = timeline;
    this.lipClock = clock;
  }

  setAnalyser(analyser) {
    this.analyser = analyser;
    this.timeData = analyser ? new Float32Array(analyser.fftSize) : null;
    this.freqData = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
  }

  setState(state) {
    this.state = state;
  }

  setLearnerSpeaking(on) {
    this.learnerSpeaking = on;
  }

  setEmotion(code, intensity = 1) {
    clearTimeout(this.holdTimer);
    this.emotion = { code: clamp(Math.round(code) || 0, 0, 9), intensity: clamp(Number(intensity) || 1, 0, 1.5) };
    this.tearStart = this.emotion.code === 9 ? performance.now() : null;
  }

  releaseEmotion() {
    clearTimeout(this.holdTimer);
    const hold = this.tuning.expression.holdAfterTurnMs;
    if (hold < 0) return;
    this.holdTimer = setTimeout(() => {
      this.emotion = { code: 0, intensity: 1 };
      this.tearStart = null;
    }, hold);
  }

  /** Show raw ARKit weights (expression editor); null to stop. */
  preview(preset) {
    this.previewWeights = preset ? expandPreset(preset) : null;
  }

  playMotion(code, amplitude = 1) {
    const clip = MOTION_CLIPS[code];
    if (clip) this.motion = { clip, start: performance.now(), amplitude };
  }

  /**
   * Test hook: show exactly what lip sync puts on screen at heard time t, by
   * stepping it at 60 Hz from 0.3 s before; the mouth then holds (forcedMouth).
   */
  simulateLipSyncAt(t) {
    const clock = this.lipClock;
    let c = t - 0.3;
    this.lipClock = () => c;
    this.forcedMouth = null;
    this.mouthW = {};
    for (const v of VISEMES) this.visemeCur[v] = 0;
    const base = performance.now();
    while (c < t - 1e-6) {
      c = Math.min(t, c + 1 / 60);
      this.update(base + c * 1000, 1 / 60);
    }
    this.forcedMouth = this.lastMouth && { visemes: { ...this.lastMouth.visemes }, arkit: { ...this.lastMouth.arkit } };
    this.lipClock = clock;
    this.renderer.render(this.scene, this.camera);
    return this.forcedMouth;
  }

  /** Test hook: jump straight to the current targets, then render. */
  settle() {
    this.snapNext = true;
    this.tick(performance.now(), true);
  }

  /** Test hook: hold a motion clip at progress p (0–1). */
  motionAt(code, p) {
    const clip = MOTION_CLIPS[code];
    this.motion = clip ? { clip, start: performance.now() - (p * clip.dur * 1000) / this.tuning.motion.speed, amplitude: 1 } : null;
    this.tick(performance.now(), true);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.holdTimer);
    this.resizeObserver.disconnect();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  info() {
    return {
      spec: this.spec,
      height: this.height,
      boneCount: this.boneCount,
      bones: Object.fromEntries(Object.entries(this.bones ?? {}).map(([k, b]) => [k, b?.name ?? null])),
      meshes: this.meshInfo,
      rigFamily: this.rigFamily,
      arkitShapes: ARKIT.filter((k) => this.availableShapes?.has(k)).length,
      extraShapes: this.extraShapes?.length ?? 0,
      visemes: VISEMES.filter((v) => this.availableShapes?.has(`viseme_${v}`)),
      rawMorphs: Object.keys(this.morphMeshes?.[0]?.mesh.morphTargetDictionary ?? {}),
      forward: this.forward?.toArray().map((n) => +n.toFixed(3)),
    };
  }

  // ---- animation ---------------------------------------------------------------

  /** Skip simulation and rendering while the 3D view is not on screen. */
  setVisible(on) {
    this.hidden = !on;
    if (on) this.resize();
  }

  tick(now, once = false) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.hidden || once) {
      if (this.ready && !this.paused) this.update(now, dt);
      this.renderer.render(this.scene, this.camera);
    }
    if (!once) this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  update(now, dt) {
    const T = this.tuning;
    const t = now / 1000;
    const weights = Object.fromEntries(this.shapeNames.map((k) => [k, 0]));

    // 1. Expression target
    let pose = { pitch: 0, yaw: 0, tilt: 0, shrug: 0, bob: 0 };
    if (this.manualWeights) {
      Object.assign(weights, this.manualWeights);
    } else {
      const presets = T.emotions?.[this.rigFamily] ?? DEFAULT_EXPRESSIONS_3D[this.rigFamily];
      const preset = this.previewWeights ?? expandPreset(presets[this.emotion.code] ?? {});
      const scale = this.previewWeights ? 1 : this.emotion.intensity * T.expression.intensity;
      for (const [k, v] of Object.entries(preset)) if (k in weights) weights[k] += v * scale;
      const ep = this.previewWeights ? null : EXPRESSION_POSE[this.emotion.code];
      if (ep) for (const [k, v] of Object.entries(ep)) pose[k] += v * scale;

      if (!this.previewWeights && this.state === 'thinking' && T.expression.processing) {
        const s = T.expression.processingStrength;
        weights.browInnerUp += 0.22 * s;
        weights.browDownLeft += 0.25 * s;
        weights.eyeSquintLeft += 0.15 * s;
        weights.mouthPressLeft += 0.18 * s;
        pose.tilt += 4 * s;
        pose.pitch -= 2 * s;
      }
      if (this.state === 'listening' || this.learnerSpeaking) {
        weights.eyeWideLeft += 0.08;
        weights.eyeWideRight += 0.08;
        weights.browInnerUp += 0.06;
        pose.tilt += 2;
      }
    }

    const tau = Math.max(0.02, T.expression.transitionMs / 1000 / 3);
    const k = this.snapNext ? 1 : 1 - Math.exp(-dt / tau);
    for (const name of this.shapeNames) this.cur[name] += (clamp(weights[name], 0, MAX_WEIGHT) - this.cur[name]) * k;
    const face = { ...this.cur };

    // 2. Motion clip
    if (this.motion) {
      const p = ((now - this.motion.start) / 1000) * T.motion.speed / this.motion.clip.dur;
      if (p >= 1) this.motion = null;
      else {
        const amp = T.motion.amplitude * this.motion.amplitude;
        const m = this.motion.clip.fn(p);
        for (const key of ['pitch', 'yaw', 'tilt', 'shrug', 'bob']) pose[key] += (m[key] ?? 0) * amp;
        for (const [name, v] of Object.entries(m.face ?? {})) face[name] = clamp((face[name] ?? 0) + v, 0, MAX_WEIGHT);
      }
    }
    if (T.motion.backchannel && this.learnerSpeaking && !this.motion && now > this.nextBackchannel) {
      if (this.nextBackchannel) this.playMotion(Math.random() < 0.6 ? 4 : 5, 0.6);
      this.nextBackchannel = now + 2400 + Math.random() * 2600;
    }
    if (!this.learnerSpeaking) this.nextBackchannel = 0;

    // 3. Lip sync + speech-linked animation
    const mouth = this.forcedMouth ?? this.lipSync(dt, now); // forcedMouth: test hook (replays a recorded mouth)
    this.lastMouth = mouth;
    const speakingAmt = clamp(this.audio.level * 3, 0, 1);
    if (mouth) {
      for (const [name, v] of Object.entries(mouth.arkit)) face[name] = clamp((face[name] ?? 0) * (1 - 0.35 * speakingAmt) + v, 0, 1);
      const sa = T.expression.speechAnimation;
      face.browInnerUp = clamp(face.browInnerUp + this.audio.emphasis * 0.18 * sa, 0, 1);
      face.browOuterUpLeft = clamp(face.browOuterUpLeft + this.audio.emphasis * 0.12 * sa, 0, 1);
      face.browOuterUpRight = clamp(face.browOuterUpRight + this.audio.emphasis * 0.12 * sa, 0, 1);
      pose.pitch += (Math.sin(t * 2.3) * 1.2 - this.audio.emphasis * 2.2) * speakingAmt * sa;
      pose.yaw += Math.sin(t * 1.3 + 0.7) * 1.6 * speakingAmt * sa;
    }

    // 4. Blink (more often while processing)
    const rate = T.blink.perMinute * (this.state === 'thinking' ? 1.6 : 1);
    let blink = 0;
    if (this.still) this.blink.next = Infinity;
    if (this.blink.start < 0 && now >= this.blink.next) this.blink.start = now;
    if (this.blink.start >= 0) {
      const p = (now - this.blink.start) / T.blink.durationMs;
      if (p >= 1) {
        this.blink.start = -1;
        const mean = 60000 / Math.max(1, rate);
        this.blink.next = now + Math.max(900, -Math.log(1 - Math.random()) * mean);
        if (Math.random() < 0.12) this.blink.next = now + 200;
      } else blink = p < 0.4 ? p / 0.4 : 1 - (p - 0.4) / 0.6;
    }
    face.eyeBlinkLeft = Math.max(face.eyeBlinkLeft, blink);
    face.eyeBlinkRight = Math.max(face.eyeBlinkRight, blink);

    // 5. Gaze: mostly at the learner, with small saccades
    if (this.still) this.gaze = { x: 0, y: 0, tx: 0, ty: 0, next: Infinity };
    if (now > this.gaze.next) {
      const away = Math.random() > T.gaze.eyeContact;
      const roam = this.state === 'idle' ? 0.5 : away ? 0.35 : 0.08;
      this.gaze.tx = (Math.random() * 2 - 1) * roam;
      this.gaze.ty = (Math.random() * 2 - 1) * roam * 0.5;
      this.gaze.next = now + 900 + Math.random() * 2400;
    }
    this.gaze.x += (this.gaze.tx - this.gaze.x) * Math.min(1, dt * 20);
    this.gaze.y += (this.gaze.ty - this.gaze.y) * Math.min(1, dt * 20);
    const gx = this.gaze.x;
    const gy = this.gaze.y;
    face.eyeLookOutLeft = clamp(face.eyeLookOutLeft + Math.max(0, gx) * 0.6, 0, 1);
    face.eyeLookInRight = clamp(face.eyeLookInRight + Math.max(0, gx) * 0.6, 0, 1);
    face.eyeLookInLeft = clamp(face.eyeLookInLeft + Math.max(0, -gx) * 0.6, 0, 1);
    face.eyeLookOutRight = clamp(face.eyeLookOutRight + Math.max(0, -gx) * 0.6, 0, 1);
    face.eyeLookUpLeft = clamp(face.eyeLookUpLeft + Math.max(0, -gy) * 0.6, 0, 1);
    face.eyeLookUpRight = clamp(face.eyeLookUpRight + Math.max(0, -gy) * 0.6, 0, 1);
    face.eyeLookDownLeft = clamp(face.eyeLookDownLeft + Math.max(0, gy) * 0.6, 0, 1);
    face.eyeLookDownRight = clamp(face.eyeLookDownRight + Math.max(0, gy) * 0.6, 0, 1);

    // 6. Idle life: breathing + sway
    const breath = this.still ? 0 : Math.sin((t * Math.PI * 2) / 4.4) * T.motion.breathing;
    const sway = this.still ? 0 : T.motion.idleSway;
    pose.tilt += Math.sin(t * 0.37 * Math.PI * 2) * 1.1 * sway;
    pose.yaw += Math.sin(t * 0.21 * Math.PI * 2 + 1) * 1.6 * sway;
    pose.pitch += Math.sin(t * 0.29 * Math.PI * 2 + 2) * 0.8 * sway;

    this.applyMorphs(face, mouth);
    this.applyPose(pose, breath);
    this.updateTears(now);
    this.snapNext = false;
  }

  lipSync(dt) {
    if (this.forcedVisemes) {
      for (const v of VISEMES) this.visemeCur[v] = this.forcedVisemes[v] ?? 0;
      return this.mouthShapes();
    }
    const T = this.tuning.lipSync;
    // Timeline: visemes analysed ahead of playback (and aligned to the transcript)
    const sample = this.lipTimeline && this.lipClock ? this.lipTimeline.sample(this.lipClock() - T.audioDelayMs / 1000, { lead: T.leadMs / 1000 }) : null;
    if (sample && T.mouth !== 'visemes' && this.retarget) return this.learnedMouth(sample, dt);
    if (sample) {
      this.lastLipSample = sample;
      for (const v of VISEMES) {
        let goal = v === 'sil' ? 0 : (sample.visemes[v] ?? 0);
        if (!CLOSING_VISEMES.has(v)) goal *= T.maxOpen;
        // fast attack so short closures (p, b, m) reach the lips; slightly slower release
        const tau = goal > this.visemeCur[v] ? 0.018 : 0.035;
        this.visemeCur[v] += (goal - this.visemeCur[v]) * (1 - Math.exp(-dt / tau));
      }
      this.audio.level += (sample.level - this.audio.level) * 0.35;
      this.audio.emphasis = Math.max(sample.emphasis, this.audio.emphasis - dt * 3);
      return this.mouthShapes();
    }
    if (!this.analyser) {
      this.audio.level += (0 - this.audio.level) * 0.2;
      return null;
    }
    // Fallback: audio level and spectral balance from the output analyser
    this.analyser.getFloatTimeDomainData(this.timeData);
    let sum = 0;
    for (let i = 0; i < this.timeData.length; i++) sum += this.timeData[i] * this.timeData[i];
    const rms = Math.sqrt(sum / this.timeData.length);
    const level = clamp((rms - T.gate) * T.gain * 3.2, 0, 1);
    this.audio.level += (level - this.audio.level) * 0.35;
    // Emphasis: rising energy onsets (stressed syllables) drive brows and nods.
    const rise = Math.max(0, level - this.audio.prev);
    this.audio.prev = level;
    this.audio.emphasis = Math.max(rise > 0.18 ? 1 : 0, this.audio.emphasis - dt * 3);

    // Spectral features → viseme class
    let target = 'sil';
    let amount = level * T.maxOpen;
    if (level > 0.03) {
      this.analyser.getByteFrequencyData(this.freqData);
      const binHz = this.analyser.context.sampleRate / this.analyser.fftSize;
      const band = (lo, hi) => {
        let s = 0;
        for (let i = Math.floor(lo / binHz); i < Math.min(this.freqData.length, hi / binHz); i++) s += this.freqData[i];
        return s;
      };
      const low = band(150, 900);
      const mid = band(900, 2600);
      const high = band(3200, 7500);
      const total = low + mid + high + 1;
      let num = 0;
      let den = 0;
      for (let i = Math.floor(250 / binHz); i < Math.min(this.freqData.length, 3500 / binHz); i++) {
        num += i * binHz * this.freqData[i];
        den += this.freqData[i];
      }
      const centroid = den ? num / den : 1200;
      if (high / total > 0.42) target = mid / total > 0.3 ? 'ch' : 'ss';
      else if (high / total > 0.3 && level < 0.35) target = 'ff';
      else if (centroid < 1000) target = level > 0.45 ? 'oh' : 'ou';
      else if (centroid > 1850) target = level > 0.4 ? 'e' : 'ih';
      else if (centroid > 1500 && level < 0.3) target = 'dd';
      else target = 'aa';
    } else amount = 0;

    for (const v of VISEMES) {
      const goal = v === target ? amount : 0;
      const tauMs = goal > this.visemeCur[v] ? T.attackMs : T.releaseMs;
      this.visemeCur[v] += (goal - this.visemeCur[v]) * (1 - Math.exp(-dt / Math.max(0.005, tauMs / 1000)));
    }
    return this.mouthShapes();
  }

  /**
   * Mouth motion learned from real speakers: predict what a person's mouth does
   * around now from the aligned phonemes, reproduce it with this face's FACS mouth
   * shapes, then make the lips meet for p/b/m and the lip touch the teeth for f/v.
   */
  learnedMouth(sample, dt) {
    const T = this.tuning.lipSync;
    const t = this.lipClock() - T.audioDelayMs / 1000 + T.leadMs / 1000;
    const y = predictMouth((x) => this.lipTimeline.classesAt(x), t);
    for (const k of Object.keys(y)) y[k] *= T.articulation;
    const goal = this.retarget.morphs(this.retarget.solve(y));
    const open = T.maxOpen / 0.9;
    for (const k of LEARNED_OPENING) if (goal[k]) goal[k] *= open;
    // lip contacts from the transcript (the sample holds them until the sound releases them)
    const pp = sample.visemes.pp ?? 0;
    const ff = sample.visemes.ff ?? 0;
    const seal = Math.max(pp, 0.85 * ff);
    for (const k of LEARNED_OPENING) if (goal[k]) goal[k] *= 1 - seal;
    if (goal.AU_18_LipPuckerer) goal.AU_18_LipPuckerer *= 1 - 0.6 * seal; // pushed-forward lips part slightly on these faces
    goal.AU_24_LipPressor = 0.35 * pp;
    const ease = (cur, target, up, down) => cur + (target - cur) * (1 - Math.exp(-dt / (target > cur ? up : down)));
    // 40 ms smoothing (with the 40 ms look-ahead) matched real mouths best on held-out GRID videos
    for (const k of new Set([...Object.keys(goal), ...Object.keys(this.mouthW)])) this.mouthW[k] = ease(this.mouthW[k] ?? 0, goal[k] ?? 0, 0.04, 0.04);
    for (const v of VISEMES) this.visemeCur[v] = ease(this.visemeCur[v], v === 'pp' ? pp : v === 'ff' ? ff : 0, 0.018, 0.035);
    this.audio.level += (sample.level - this.audio.level) * 0.35;
    this.audio.emphasis = Math.max(sample.emphasis, this.audio.emphasis - dt * 3);
    this.lastLipSample = sample;
    return { visemes: this.visemeCur, arkit: this.mouthW };
  }

  /** Current visemes → morph weights (visemes, or ARKit mouth shapes for GLBs without visemes). */
  mouthShapes() {
    const T = this.tuning.lipSync;
    // Lip contact wins: while the lips close (p b m) or touch the teeth (f v), the
    // shapes that open the mouth fade out, or their sum would leave a gap.
    const c = { ...this.visemeCur };
    const seal = Math.max(c.pp, 0.85 * c.ff);
    for (const v of VISEMES) if (v !== 'pp' && v !== 'ff') c[v] *= 1 - seal;
    if (c.pp > c.ff) c.ff *= 1 - c.pp;
    const open = Math.max(c.aa, c.oh * 0.8, c.e * 0.6, c.ih * 0.45, c.ou * 0.4, c.ch * 0.3, (c.dd + c.nn + c.kk) * 0.3);
    const arkit = { jawOpen: open * T.jawBoost };
    if (this.hasVisemes) {
      // the model's own oo/oh/w visemes round the lips only slightly; push them forward a little more
      arkit.mouthPucker = c.ou * 0.75 + c.ch * 0.2;
      arkit.mouthFunnel = c.oh * 0.35 + c.ou * 0.45 + c.ch * 0.25;
    } else {
      // ARKit-only fallback for GLB models without visemes
      arkit.jawOpen = open * 0.65;
      arkit.mouthFunnel = c.oh * 0.6 + c.ou * 0.4 + c.ch * 0.3;
      arkit.mouthPucker = c.ou * 0.7 + c.ch * 0.3;
      arkit.mouthStretchLeft = arkit.mouthStretchRight = c.e * 0.35 + c.ih * 0.25 + c.ss * 0.2;
      arkit.mouthClose = c.pp * 0.8;
      arkit.mouthPressLeft = arkit.mouthPressRight = c.pp * 0.35;
      arkit.mouthRollLower = c.ff * 0.6;
      arkit.mouthUpperUpLeft = arkit.mouthUpperUpRight = c.ff * 0.2;
    }
    return { visemes: c, arkit };
  }

  applyMorphs(face, mouth) {
    for (const { mesh, map } of this.morphMeshes) {
      const inf = mesh.morphTargetInfluences;
      for (const [name, index] of Object.entries(map)) {
        if (name.startsWith('viseme_')) inf[index] = mouth ? clamp(mouth.visemes[name.slice(7)] ?? 0, 0, 1) : 0;
        else inf[index] = face[name] ?? 0;
      }
    }
  }

  /** Additive world-space rotation of a bone around `axis` (degrees). */
  rotateWorld(bone, axis, deg) {
    if (!bone || !deg) return;
    const parentQ = bone.parent.getWorldQuaternion(new THREE.Quaternion());
    const q = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(deg));
    // local' = parent⁻¹ · q · parent · local
    const local = parentQ.clone().invert().multiply(q).multiply(parentQ).multiply(bone.quaternion);
    bone.quaternion.copy(local);
    bone.updateWorldMatrix(false, true);
  }

  applyPose(pose, breath) {
    for (const { bone, q, p } of this.rest.values()) {
      bone.quaternion.copy(q);
      bone.position.copy(p);
    }
    this.model.updateMatrixWorld(true);
    const b = this.bones;
    const spine = b.spine2 ?? b.spine1 ?? b.spine;
    // Breathing: small chest pitch and shoulder rise
    this.rotateWorld(spine, this.right, -0.9 * breath);
    // Head: split pitch/yaw/tilt between neck and head
    const split = [
      [b.neck, 0.4],
      [b.head, 0.6],
    ];
    for (const [bone, share] of split) {
      if (!bone) continue;
      this.rotateWorld(bone, this.right, pose.pitch * share);
      this.rotateWorld(bone, this.up, pose.yaw * share);
      this.rotateWorld(bone, this.forward, -pose.tilt * share);
    }
    // Shoulders: shrug / tap-table bob / breathing
    const shoulderLift = 4 * (pose.shrug ?? 0) + 1.6 * (pose.bob ?? 0) + 0.5 * breath;
    if (b.leftClavicle) this.rotateWorld(b.leftClavicle, this.forward, shoulderLift);
    if (b.rightClavicle) this.rotateWorld(b.rightClavicle, this.forward, -shoulderLift);
  }

  // ---- tears (emotion 9) ---------------------------------------------------------

  updateTears(now) {
    const show = this.tearStart != null && this.bones.head && this.bones.leftEye && this.bones.rightEye;
    if (!show) {
      if (this.tears) this.tears.forEach((m) => (m.visible = false));
      return;
    }
    if (!this.tears) {
      const geo = new THREE.SphereGeometry(1, 14, 12);
      geo.scale(0.6, 1.5, 0.45);
      // Glossy, slightly bluish drops: clearcoat gives the bright highlight that reads as "wet" at small sizes.
      const mat = new THREE.MeshPhysicalMaterial({ color: '#dcecff', roughness: 0.02, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, transparent: true, opacity: 0.85, envMapIntensity: 2.5 });
      this.tears = [new THREE.Mesh(geo, mat), new THREE.Mesh(geo, mat)];
      this.tears.forEach((m) => this.scene.add(m));
    }
    const eyeGap = this.worldPos(this.bones.leftEye).distanceTo(this.worldPos(this.bones.rightEye));
    if (this.tearPathsFor !== this.tearStart) {
      this.tearPaths = this.traceTearPaths(eyeGap);
      this.tearPathsFor = this.tearStart;
    }
    const size = eyeGap * 0.07;
    const head = this.bones.head;
    this.tears.forEach((m, i) => {
      const path = this.tearPaths[i];
      // rAF timestamps can precede tearStart slightly, so clamp elapsed time at 0.
      const elapsed = Math.max(0, now - this.tearStart) / 1000;
      const cycle = ((elapsed + i * 0.9) % 2.6) / 2.6;
      // Walk down the traced cheek path; points are stored in head space so tears follow the head.
      const f = cycle * (path.length - 1);
      const k = Math.min(path.length - 2, Math.floor(f));
      const local = path[k].clone().lerp(path[k + 1], f - k);
      m.position.copy(head.localToWorld(local));
      m.quaternion.copy(head.getWorldQuaternion(new THREE.Quaternion()));
      m.scale.setScalar(size * (1 - cycle * 0.3));
      m.material.opacity = 0.85 * Math.min(1, (1 - cycle) * 1.6);
      m.visible = true;
    });
  }

  /**
   * For each eye, cast rays from in front of the face onto the (skinned, morphed)
   * head mesh at several heights below the lower lid, and keep the hit points
   * just above the skin. Returns paths in head-bone space.
   */
  traceTearPaths(eyeGap) {
    const mesh = this.morphMeshes[0]?.mesh;
    const head = this.bones.head;
    const raycaster = new THREE.Raycaster();
    this.model.updateMatrixWorld(true);
    return [this.bones.leftEye, this.bones.rightEye].map((eye, i) => {
      // this.right points to the patient's right; the left eye drifts toward the patient's left.
      const outward = i === 0 ? -1 : 1;
      const eyePos = this.worldPos(eye);
      const points = [];
      for (let s = 0; s <= 5; s++) {
        const target = eyePos
          .clone()
          .addScaledVector(this.up, -eyeGap * (0.2 + s * 0.15))
          .addScaledVector(this.right, outward * eyeGap * (0.04 + s * 0.025));
        const origin = target.clone().addScaledVector(this.forward, eyeGap * 4);
        raycaster.set(origin, this.forward.clone().negate());
        const hit = mesh ? raycaster.intersectObject(mesh, false)[0] : null;
        const surface = hit ? hit.point : target.addScaledVector(this.forward, eyeGap * 0.55);
        points.push(head.worldToLocal(surface.addScaledVector(this.forward, eyeGap * 0.03)));
      }
      return points;
    });
  }
}
