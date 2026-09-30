// Facial-expression feedback for the student, from their camera, entirely in the page (MediaPipe Face
// Landmarker blendshapes; nothing is sent anywhere). One movement drives one sample prompt, as VOICE asked:
// start with a movement that is detected reliably, so the SLP team can judge what guidance helps.
//
// Each person's resting face differs (some brows sit low, some mouths turn up), so a movement is measured
// against the student's own neutral face, learned in the first seconds of the session.

import { createVision } from './movement-vision.js';

export const FACE_RULES = {
  smile: {
    label: 'Smile',
    metric: (b) => ((b.mouthSmileLeft ?? 0) + (b.mouthSmileRight ?? 0)) / 2,
    rise: 0.3,
    holdSeconds: 0.5,
    prompt: 'Nice warm smile: it helps Maria feel at ease.',
    tone: 'good',
  },
  frown: {
    label: 'Frown (brows drawn down)',
    metric: (b) => ((b.browDownLeft ?? 0) + (b.browDownRight ?? 0)) / 2,
    rise: 0.2,
    holdSeconds: 1.2,
    prompt: 'Try relaxing your face: a calm, encouraging expression helps Maria.',
    tone: 'tip',
  },
};

/**
 * The detection itself, apart from the camera, so it can be tested on recorded scores: feed each frame's
 * blendshape scores ({ name: 0..1 }, or null when no face is seen) with its time in seconds.
 * Returns { kind, value, base } once per movement that rises `rise` above the student's neutral level and
 * holds for `holdSeconds`, and only `cooldownSeconds` after the last prompt; otherwise null.
 */
export class FaceRule {
  constructor(kind, { cooldownSeconds = 30, baselineSeconds = 3 } = {}) {
    this.kind = kind;
    this.rule = FACE_RULES[kind];
    Object.assign(this, { cooldownSeconds, baselineSeconds });
    this.samples = [];
    this.base = null;
    this.heldSince = null;
    this.inMovement = false;
    this.lastPrompt = -Infinity;
    this.movements = 0; // every movement, prompted or not (for the evidence)
  }

  push(scores, t) {
    if (!scores) {
      this.heldSince = null;
      return null;
    }
    const v = this.rule.metric(scores);
    if (this.base == null) {
      // the neutral face: the median of the first seconds with a face in view
      this.samples.push(v);
      this.t0 ??= t;
      if (t - this.t0 >= this.baselineSeconds && this.samples.length >= 10) {
        const s = [...this.samples].sort((a, b) => a - b);
        this.base = s[s.length >> 1];
      }
      return null;
    }
    const up = v - this.base >= this.rule.rise;
    if (!up) {
      this.heldSince = null;
      this.inMovement = false;
      // the neutral level follows slow changes (light, posture), but not the movement itself
      if (v < this.base + this.rule.rise / 2) this.base += (v - this.base) * 0.01;
      return null;
    }
    this.heldSince ??= t;
    if (this.inMovement || t - this.heldSince < this.rule.holdSeconds) return null;
    this.inMovement = true;
    this.movements++;
    if (t - this.lastPrompt < this.cooldownSeconds) return null;
    this.lastPrompt = t;
    return { kind: this.kind, value: v, base: this.base };
  }
}

/**
 * Runs a FaceRule on a camera stream, about 10 times a second (kind null: no prompt rule, the face is only
 * tracked), and hands every frame's blendshape scores to onScores (the expression estimate, face-emotion.js).
 * hands: also find the hands, 15 times a second, and hand each frame's head pose and hands to onFrame (the
 * student's movements, movement.js): a nod lasts about half a second, so it needs the faster rate.
 */
export class FaceCoach {
  constructor({ kind = 'smile', onPrompt = () => {}, onMovement = () => {}, onScores = () => {}, onFrame = null, hands = false, log = () => {}, cooldownSeconds = 30 } = {}) {
    Object.assign(this, { onPrompt, onMovement, onScores, onFrame, hands, log });
    this.rule = kind ? new FaceRule(kind, { cooldownSeconds }) : null;
    this.seenFrames = 0;
    this.faceFrames = 0;
  }

  async start(stream) {
    if (!stream?.getVideoTracks?.().length) throw new Error('the camera stream has no picture');
    const video = document.createElement('video');
    Object.assign(video, { muted: true, playsInline: true, srcObject: stream });
    // kept in the page (off to the side) so the browser keeps decoding it
    video.style.cssText = 'position:fixed;left:-10px;top:-10px;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.append(video);
    await video.play().catch(() => {});
    this.video = video;
    this.landmarker = await createVision({ hands: this.hands });
    if (this.stopped) return this.stop();
    this.log(`face tracking started (${this.rule ? FACE_RULES[this.rule.kind].label : 'no prompt rule'}${this.hands ? ', with hands' : ''})`);
    let last = 0;
    this.timer = setInterval(() => {
      if (!this.landmarker || video.readyState < 2) return;
      const now = performance.now();
      if (now <= last) return;
      last = now;
      let scores = null;
      let frame = { t: now / 1000, face: null, hands: [] };
      // a camera that has lost its picture (track ended or muted) counts as no face: MediaPipe rejects 0×0 frames
      if (video.videoWidth && video.videoHeight) {
        try {
          ({ scores, frame } = this.landmarker.detect(video, now));
          frame.t = now / 1000;
        } catch {
          return;
        }
      }
      this.seenFrames++;
      if (scores) this.faceFrames++;
      try {
        this.onScores(scores, now / 1000);
      } catch (err) {
        if (!this.scoresFailed) this.log(`expression estimate failed: ${err.message}`);
        this.scoresFailed = true;
      }
      if (this.onFrame) {
        try {
          this.onFrame(frame);
        } catch (err) {
          if (!this.frameFailed) this.log(`movement tracking failed: ${err.message}`);
          this.frameFailed = true;
        }
      }
      if (!this.rule) return;
      const before = this.rule.movements;
      const p = this.rule.push(scores, now / 1000);
      if (this.rule.movements > before) this.onMovement({ kind: this.rule.kind, value: this.rule.rule.metric(scores) });
      if (p) this.onPrompt({ ...p, text: FACE_RULES[p.kind].prompt, tone: FACE_RULES[p.kind].tone });
    }, this.hands ? 66 : 100);
  }

  /** Share of frames with a face in view (the camera framing), and how many movements were seen. */
  get stats() {
    return { faceVisible: this.seenFrames ? this.faceFrames / this.seenFrames : null, movements: this.rule?.movements ?? 0, frames: this.seenFrames };
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    try {
      this.landmarker?.close();
    } catch {}
    this.landmarker = null;
    if (this.video) {
      this.video.srcObject = null;
      this.video.remove();
    }
  }
}
