// MediaPipe in the page, for the student's camera: one call per frame gives the face's blendshape scores (the
// smile prompt and the expression estimate), the head's pose and distance, and the hands (movement.js).
// Used by face-coach.js in the app and by scripts/movement-bench.mjs on rendered and recorded test videos, so
// both run exactly the same detection.

import { geometry } from './face-emotion.js';

const VISION = '/vendor/mediapipe/vision_bundle.mjs';
const WASM_BASE = '/vendor/mediapipe/wasm';
export const MODEL_URLS = {
  face: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  hand: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
};

const deg = (r) => (r * 180) / Math.PI;

/**
 * Head pose from MediaPipe's facial transformation matrix (4×4, column-major): the rotation and position of the
 * canonical face in camera space. Yaw: turning (positive = the face turns toward the picture's right), pitch:
 * nodding (negative = the head goes down; measured on rendered heads turned by known angles, movement bench),
 * roll: tilting; distance: from the camera, in MediaPipe's centimetres.
 */
export function headPose(m) {
  if (!m || m.length < 16) return null;
  const R = (r, c) => m[c * 4 + r];
  const yaw = deg(Math.atan2(R(0, 2), R(2, 2)));
  const pitch = -deg(Math.atan2(-R(1, 2), Math.hypot(R(0, 2), R(2, 2))));
  const roll = deg(Math.atan2(R(1, 0), R(1, 1)));
  const distance = Math.hypot(m[12], m[13], m[14]);
  return { yaw, pitch, roll, distance };
}

const sub = (a, b) => [a.x - b.x, a.y - b.y, a.z - b.z];
const len = (v) => Math.hypot(v[0], v[1], v[2]);
const dist = (a, b) => len(sub(a, b));

/**
 * How straight a finger is: the knuckle-to-tip distance over the length along its bones (1 = straight,
 * about 0.5 or less = curled). From the hand's world landmarks (metres), so the camera's angle matters little.
 */
export function straightness(w, [mcp, pip, dip, tip]) {
  const along = dist(w[mcp], w[pip]) + dist(w[pip], w[dip]) + dist(w[dip], w[tip]);
  return along > 0 ? dist(w[mcp], w[tip]) / along : 0;
}

/** How straight the index finger is and the straightest of the middle, ring and little fingers (0-1 each). */
export function fingerShape(world) {
  if (!world || world.length < 21) return null;
  const index = straightness(world, [5, 6, 7, 8]);
  const others = Math.max(...[[9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]].map((f) => straightness(world, f)));
  return { index, others };
}

/** Pointing: the index finger straight, the middle, ring and little fingers curled. */
export function isPointing(world) {
  const f = fingerShape(world);
  return Boolean(f) && f.index > 0.86 && f.others < 0.72;
}

/** The face and hands of one detection result, in picture heights (x from 0 to width/height). */
export function toFrame(faceResult, handResult, aspect, t) {
  const lm = faceResult?.faceLandmarks?.[0];
  let face = null;
  if (lm?.length) {
    const pose = headPose(faceResult.facialTransformationMatrixes?.[0]?.data);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of lm) {
      x0 = Math.min(x0, p.x * aspect);
      x1 = Math.max(x1, p.x * aspect);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
    // where the eyes look, from the blendshapes (0-1 each): down - up, and toward the picture's right - left
    // (looking down at notes is often mostly the eyes, the head moving only 10°)
    const bs = Object.fromEntries((faceResult.faceBlendshapes?.[0]?.categories ?? []).map((c) => [c.categoryName, c.score]));
    const avg = (a, b) => ((bs[a] ?? 0) + (bs[b] ?? 0)) / 2;
    const gaze = bs.eyeLookDownLeft != null ? { down: avg('eyeLookDownLeft', 'eyeLookDownRight') - avg('eyeLookUpLeft', 'eyeLookUpRight'), right: avg('eyeLookOutRight', 'eyeLookInLeft') - avg('eyeLookOutLeft', 'eyeLookInRight') } : null;
    if (pose) face = { ...pose, gaze, box: { x0, y0, x1, y1 } };
  }
  const hands = [];
  for (const [i, pts] of (handResult?.landmarks ?? []).entries()) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p.x * aspect);
      x1 = Math.max(x1, p.x * aspect);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
    // the palm's centre (wrist and knuckles): steadier than the fingertips, which jitter and move on their own
    const palm = [0, 5, 9, 13, 17];
    const center = { x: (palm.reduce((s, k) => s + pts[k].x, 0) / palm.length) * aspect, y: palm.reduce((s, k) => s + pts[k].y, 0) / palm.length };
    const size = Math.hypot((pts[9].x - pts[0].x) * aspect, pts[9].y - pts[0].y);
    const shape = fingerShape(handResult.worldLandmarks?.[i]);
    hands.push({
      center,
      size,
      box: { x0, y0, x1, y1 },
      pointing: Boolean(shape) && shape.index > 0.86 && shape.others < 0.72,
      fingers: shape,
      side: handResult.handedness?.[i]?.[0]?.categoryName ?? null,
    });
  }
  return { t, face, hands };
}

/**
 * The landmarkers. hands: also find the hands (movement capture). models: where the model files are (the
 * bench serves local copies). Returns { detect(source, ms) → { scores, frame }, close() }.
 */
// Hands moving fast blur on a webcam: finding them needs a low detection threshold (at 0.5 MediaPipe lost most of a
// real wave), while a low tracking threshold keeps following a hand with worse landmarks (curled fingers read as
// straight), so a hand is re-found when tracking weakens (movement bench probe)
export async function createVision({ hands = false, models = MODEL_URLS, delegate = 'GPU', handDetection = 0.2, handPresence = 0.2, handTracking = 0.5, handConfidence = null } = {}) {
  if (handConfidence != null) handDetection = handPresence = handTracking = handConfidence;
  const { FilesetResolver, FaceLandmarker, HandLandmarker } = await import(VISION);
  const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
  const make = async (Kind, opts) => {
    try {
      return await Kind.createFromOptions(fileset, { ...opts, baseOptions: { ...opts.baseOptions, delegate } });
    } catch (err) {
      if (delegate === 'CPU') throw err;
      return Kind.createFromOptions(fileset, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'CPU' } });
    }
  };
  const faceLm = await make(FaceLandmarker, { baseOptions: { modelAssetPath: models.face }, runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true });
  const handLm = hands ? await make(HandLandmarker, { baseOptions: { modelAssetPath: models.hand }, runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: handDetection, minHandPresenceConfidence: handPresence, minTrackingConfidence: handTracking }) : null;
  let last = -1;
  return {
    hands: Boolean(handLm),
    /** One frame (a video or canvas) at time ms (increasing). */
    detect(source, ms) {
      const t = Math.max(ms, last + 1); // MediaPipe wants strictly increasing timestamps
      last = t;
      const w = source.videoWidth || source.width || 4;
      const h = source.videoHeight || source.height || 3;
      const r = faceLm.detectForVideo(source, t);
      const cats = r.faceBlendshapes?.[0]?.categories;
      const scores = cats ? Object.fromEntries(cats.map((c) => [c.categoryName, c.score])) : null;
      // the landmark geometry, for the expression estimate (face-emotion.js)
      if (scores) scores._geo = geometry(r.faceLandmarks?.[0], w / h);
      const hr = handLm ? handLm.detectForVideo(source, t) : null;
      return { scores, frame: toFrame(r, hr, w / h, t / 1000) };
    },
    close() {
      try {
        faceLm.close();
      } catch {}
      try {
        handLm?.close();
      } catch {}
    },
  };
}
