// In the bench page (scripts/movement-bench.mjs): a 3D person performs the scenario in front of a webcam-like
// camera, each frame is rendered, and the app's own detection (movement-vision.js + movement.js) reads it.
import * as THREE from 'three';
import { Avatar3D, CHARACTERS, DEFAULT_TUNING_3D } from '/js/avatar3d.js';
import { createVision } from '/js/movement-vision.js';
import { MovementTracker } from '/js/movement.js';
import { scenario, poseAt } from '/bench/scenario.js';

let avatar = null;
let snapshot = null; // every bone's rest rotation after posing
let cam = null; // { focus, dist, up } of the webcam
let vision = null;
let out2d = null; // the picture the detector sees (with optional blur and noise)
const v3 = (x, y, z) => new THREE.Vector3(x, y, z);

/** What the tracker was given for a frame (to replay it with changed tracker settings, movement-bench.mjs replay). */
const r4 = (x) => Math.round(x * 10000) / 10000;
const box4 = (b) => b && { x0: r4(b.x0), y0: r4(b.y0), x1: r4(b.x1), y1: r4(b.y1) };
function rawFrame(f) {
  return {
    t: f.t,
    face: f.face && { yaw: r4(f.face.yaw), pitch: r4(f.face.pitch), roll: r4(f.face.roll), distance: r4(f.face.distance), box: box4(f.face.box), gaze: f.face.gaze && { down: r4(f.face.gaze.down), right: r4(f.face.gaze.right) } },
    hands: f.hands.map((h) => ({ center: { x: r4(h.center.x), y: r4(h.center.y) }, size: r4(h.size), box: box4(h.box), pointing: h.pointing, fingers: h.fingers && { index: r4(h.fingers.index), others: r4(h.fingers.others) } })),
  };
}

window.bench = {
  /** Load a character in a w×h picture, standing in a plain room, framed like a laptop webcam. */
  async load({ character = 'maria', width = 640, height = 480, fov = 48, above = 0, models }) {
    const stage = document.getElementById('stage');
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    const tuning = structuredClone(DEFAULT_TUNING_3D);
    tuning.scene = 'studio';
    tuning.framing = 'upper';
    avatar = new Avatar3D(stage, tuning, { preserveDrawingBuffer: true, still: true });
    avatar.resizeObserver.disconnect();
    await avatar.load(CHARACTERS[character]);
    avatar.hidden = true; // the bench renders each frame itself
    cancelAnimationFrame(avatar.raf);
    avatar.renderer.setPixelRatio(1);
    avatar.renderer.setSize(width, height, false);
    avatar.camera.aspect = width / height;
    // the webcam: wide angle, about arm's length, the top of the head to the middle of the chest in view
    const H = avatar.height;
    const focus = (avatar.eyePos ?? avatar.headPos).clone().addScaledVector(avatar.up, -0.06 * H);
    avatar.camera.fov = fov;
    const dist = (0.32 * H) / 2 / Math.tan(THREE.MathUtils.degToRad(fov / 2));
    cam = { focus, dist, above: above * H };
    snapshot = [];
    avatar.model.traverse((o) => o.isBone && snapshot.push([o, o.quaternion.clone(), o.position.clone()]));
    out2d = document.createElement('canvas');
    out2d.width = width;
    out2d.height = height;
    vision = await createVision({ hands: true, models: models ?? { face: '/mp/face_landmarker.task', hand: '/mp/hand_landmarker.task' }, delegate: 'CPU' });
    // which way the rig turns: positive pitch should move the eyes down the picture, positive yaw to the right
    this.signs = { pitch: 1, yaw: 1 };
    const eye0 = this.eyeOnScreen({ pitch: 0, yaw: 0 });
    const down = this.eyeOnScreen({ pitch: -10, yaw: 0 });
    const right = this.eyeOnScreen({ pitch: 0, yaw: 10 });
    this.signs.pitch = down.y < eye0.y ? 1 : -1; // screen y points up: going down lowers it
    this.signs.yaw = right.x > eye0.x ? 1 : -1;
    return { height: H, signs: this.signs, bones: Object.fromEntries(Object.entries(avatar.bones).map(([k, b]) => [k, Boolean(b)])) };
  },

  eyeOnScreen(p) {
    this.pose({ pitch: p.pitch, yaw: p.yaw, tilt: 0, lean: 1, hand: null });
    // the eyes as they move with the head
    const le = avatar.bones.leftEye, re = avatar.bones.rightEye;
    const w = le && re ? avatar.worldPos(le).add(avatar.worldPos(re)).multiplyScalar(0.5) : avatar.worldPos(avatar.bones.head);
    avatar.camera.updateMatrixWorld();
    return w.project(avatar.camera);
  },

  /** Put the person and camera into pose p (scenario.js poseAt). */
  pose(p) {
    for (const [b, q, pos] of snapshot) {
      b.quaternion.copy(q);
      b.position.copy(pos);
    }
    avatar.model.updateMatrixWorld(true);
    const s = this.signs ?? { pitch: 1, yaw: 1 };
    // the rig's own head pose (split between neck and head); applyPose resets those bones to its rest first
    avatar.applyPose({ pitch: p.pitch * s.pitch, yaw: p.yaw * s.yaw, tilt: p.tilt ?? 0, shrug: 0, bob: 0 }, 0);
    if (p.hand && p.hand.amount > 0.01) this.arm(p.hand);
    avatar.model.updateMatrixWorld(true);
    const c = avatar.camera;
    c.position.copy(cam.focus).addScaledVector(avatar.forward, cam.dist * p.lean).addScaledVector(avatar.up, cam.above);
    c.near = 5;
    c.far = 5000;
    c.lookAt(cam.focus);
    c.updateProjectionMatrix();
    avatar.placeLights(cam.focus, cam.dist);
  },

  /** The right arm (the picture's left) brings the hand to a place in front of the body, by two-bone IK. */
  arm(hand) {
    const b = avatar.bones;
    const up = b.rightUpperArm, fore = b.rightForearm, wrist = b.rightHand;
    if (!up || !fore || !wrist) return;
    const H = avatar.height;
    const eye = avatar.eyePos ?? avatar.headPos;
    const side = avatar.worldPos(b.rightUpperArm).sub(avatar.worldPos(b.leftUpperArm)).normalize(); // toward its right
    const F = avatar.forward, U = avatar.up;
    const spots = {
      chest: eye.clone().addScaledVector(U, -0.15 * H).addScaledVector(F, 0.14 * H).addScaledVector(side, 0.04 * H),
      point: eye.clone().addScaledVector(U, -0.09 * H).addScaledVector(F, 0.11 * H).addScaledVector(side, 0.07 * H),
      chin: eye.clone().addScaledVector(U, -0.105 * H).addScaledVector(F, 0.04 * H).addScaledVector(side, 0.015 * H),
    };
    const S = avatar.worldPos(up);
    const rest = avatar.worldPos(wrist);
    let T = spots[hand.at].clone().addScaledVector(side, (hand.dx ?? 0) * (H / 165)).addScaledVector(U, (hand.dy ?? 0) * (H / 165));
    // on the way up the hand comes from its resting place
    T = rest.clone().lerp(T, hand.amount);
    const E0 = avatar.worldPos(fore), W0 = rest;
    const a = S.distanceTo(E0), c = E0.distanceTo(W0);
    const dir = T.clone().sub(S);
    const d = Math.min(a + c - 0.01, Math.max(Math.abs(a - c) + 0.01, dir.length()));
    dir.normalize();
    const pole = U.clone().multiplyScalar(-1).addScaledVector(side, 0.6).addScaledVector(F, -0.2);
    const poleDir = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize();
    const x = (a * a - c * c + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, a * a - x * x));
    const E = S.clone().addScaledVector(dir, x).addScaledVector(poleDir, h);
    avatar.aimBone(up, fore, E.clone().sub(S).normalize());
    const W = S.clone().addScaledVector(dir, d);
    avatar.aimBone(fore, wrist, W.clone().sub(E).normalize());
    // the palm faces the camera (open hand, pointing) or the face (on the chin)
    avatar.rollForearm('right', hand.at === 'chin' ? F.clone().negate() : F.clone());
    const fingers = this.fingers('right');
    const tipDir = hand.at === 'point' ? F.clone().multiplyScalar(0.55).addScaledVector(U, 0.65).addScaledVector(side, -0.25) : hand.at === 'chin' ? U.clone().multiplyScalar(0.9).addScaledVector(F, -0.3) : U.clone().addScaledVector(F, 0.25);
    const middle = fingers.find((f) => f.n === 2) ?? fingers.find((f) => !f.thumb);
    if (middle) avatar.aimBone(wrist, middle.bones[0], tipDir.normalize());
    const palm = avatar.palmNormal('right');
    if (palm) {
      if (hand.fingers === 'point') this.curl('right', palm, { 0: 35, 1: 0, 2: 85, 3: 85, 4: 85 });
      else this.curl('right', palm, { 0: 5, 1: 6, 2: 6, 3: 8, 4: 10 });
    }
  },

  /** Rocketbox finger chains by number (0 thumb ... 4 little finger), knuckle to tip. */
  fingers(sideName) {
    const re = new RegExp(`${sideName === 'right' ? 'R' : 'L'}[ _]Finger(\\d)(\\d?)$`, 'i');
    const chains = {};
    avatar.model.traverse((o) => {
      const m = o.isBone && re.exec(o.name.trim());
      if (!m) return;
      (chains[m[1]] ??= [])[m[2] === '' ? 0 : Number(m[2])] = o;
    });
    return Object.entries(chains).map(([n, bones]) => ({ n: Number(n), thumb: n === '0', bones: bones.filter(Boolean) }));
  },

  /** Curl each finger by its own angle per joint, toward the palm. */
  curl(sideName, palm, degs) {
    for (const { n, bones } of this.fingers(sideName)) {
      const deg = degs[n] ?? 0;
      if (!deg) continue;
      bones.forEach((bone, i) => {
        const child = bones[i + 1] ?? bone.children.find((c) => c.isBone);
        if (!child) return;
        const from = avatar.worldPos(bone);
        const dir = avatar.worldPos(child).sub(from).normalize();
        const axis = new THREE.Vector3().crossVectors(dir, palm).normalize();
        if (axis.lengthSq() < 1e-6) return;
        avatar.turnTowards(bone, axis, deg * (i === 0 ? 0.8 : 1), () => avatar.worldPos(child), palm);
      });
    }
  },

  /** Render the current pose into the detector's picture. noise: 0-1 (sensor noise and a little blur). */
  render(noise = 0) {
    avatar.renderer.render(avatar.scene, avatar.camera);
    const g = out2d.getContext('2d', { willReadFrequently: true });
    // a plain wall behind (the render is transparent there), lit a little unevenly like a room
    const wall = g.createLinearGradient(0, 0, out2d.width, out2d.height);
    wall.addColorStop(0, '#cfc7bc');
    wall.addColorStop(1, '#a89f94');
    g.fillStyle = wall;
    g.fillRect(0, 0, out2d.width, out2d.height);
    g.filter = noise > 0 ? `blur(${(0.5 + noise).toFixed(2)}px)` : 'none';
    g.drawImage(avatar.renderer.domElement, 0, 0, out2d.width, out2d.height);
    g.filter = 'none';
    if (noise > 0) {
      const img = g.getImageData(0, 0, out2d.width, out2d.height);
      const d = img.data;
      let seed = 12345 + (this.frameNo ?? 0) * 7919;
      const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) - 0.5;
      for (let i = 0; i < d.length; i += 4) {
        const n = rnd() * 40 * noise;
        d[i] = d[i] + n;
        d[i + 1] = d[i + 1] + n;
        d[i + 2] = d[i + 2] + n;
      }
      g.putImageData(img, 0, 0);
    }
    return out2d;
  },

  /** Run the scenario: every frame posed, rendered and read. Returns the truth, what was read, and the tracker's report. */
  async run({ fps = 15, speed = 1, size = 1, noise = 0, from = 0, to = null, options = {} } = {}) {
    const sc = scenario({ speed, size });
    const tracker = new MovementTracker(options);
    const frames = [];
    const end = to ?? sc.duration;
    for (let i = Math.round(from * fps); i / fps <= end; i++) {
      const t = i / fps;
      this.frameNo = i;
      const p = poseAt(sc, t);
      this.pose(p);
      const pic = this.render(noise);
      const { frame } = vision.detect(pic, Math.round(t * 1000) + 1);
      frame.t = t;
      const r = tracker.push(frame);
      frames.push({
        t,
        truth: { pitch: +p.pitch.toFixed(2), yaw: +p.yaw.toFixed(2), lean: +p.lean.toFixed(3), hand: p.hand ? `${p.hand.at}:${p.hand.amount.toFixed(2)}` : null },
        face: frame.face ? { yaw: +frame.face.yaw.toFixed(2), pitch: +frame.face.pitch.toFixed(2), roll: +frame.face.roll.toFixed(2), distance: +frame.face.distance.toFixed(2) } : null,
        hands: frame.hands.map((h) => ({ x: +h.center.x.toFixed(3), y: +h.center.y.toFixed(3), size: +h.size.toFixed(3), pointing: h.pointing, fi: h.fingers ? [+h.fingers.index.toFixed(2), +h.fingers.others.toFixed(2)] : null, speed: +(h.speedSmooth ?? 0).toFixed(2) })),
        posture: r?.posture ?? null,
        lean: r?.lean ?? null,
        events: r?.events?.map((e) => e.kind) ?? [],
        raw: rawFrame(frame),
      });
    }
    return { steps: sc.steps.map(([a, b, kind, o]) => ({ from: a, to: b, kind, expect: o.expect })), frames, summary: tracker.summary() };
  },

  /** A recorded take: its JPEG frames ({ url, t }) read in order by the same detection. */
  async runFrames({ frames: list, steps, options = {}, visionOptions = null }) {
    if (visionOptions) {
      vision?.close();
      vision = await createVision({ hands: true, models: { face: '/mp/face_landmarker.task', hand: '/mp/hand_landmarker.task' }, delegate: 'CPU', ...visionOptions });
    }
    vision ??= await createVision({ hands: true, models: { face: '/mp/face_landmarker.task', hand: '/mp/hand_landmarker.task' }, delegate: 'CPU' });
    const tracker = new MovementTracker(options);
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    const frames = [];
    for (const { url, t } of list) {
      const img = await createImageBitmap(await (await fetch(url)).blob());
      if (c.width !== img.width) {
        c.width = img.width;
        c.height = img.height;
      }
      g.drawImage(img, 0, 0);
      img.close();
      const { frame } = vision.detect(c, Math.round(t * 1000) + 1);
      frame.t = t;
      const r = tracker.push(frame);
      frames.push({
        t,
        face: frame.face ? { yaw: +frame.face.yaw.toFixed(2), pitch: +frame.face.pitch.toFixed(2), roll: +frame.face.roll.toFixed(2), distance: +frame.face.distance.toFixed(2) } : null,
        hands: frame.hands.map((h) => ({ x: +h.center.x.toFixed(3), y: +h.center.y.toFixed(3), size: +h.size.toFixed(3), pointing: h.pointing, fi: h.fingers ? [+h.fingers.index.toFixed(2), +h.fingers.others.toFixed(2)] : null, speed: +(h.speedSmooth ?? 0).toFixed(2) })),
        posture: r?.posture ?? null,
        lean: r?.lean ?? null,
        events: r?.events?.map((e) => e.kind) ?? [],
        raw: rawFrame(frame),
      });
    }
    return { steps, frames, summary: tracker.summary() };
  },

  /** A picture of the scenario at time t (for looking at the poses). */
  snap(t, { speed = 1, size = 1, noise = 0 } = {}) {
    const sc = scenario({ speed, size });
    this.pose(poseAt(sc, t));
    return this.render(noise).toDataURL('image/jpeg', 0.85);
  },
};
