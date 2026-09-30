// The student's movements during a session, from their camera, entirely in the page: where they look (facing the
// patient on the screen, or away), nods and head shakes, leaning in or sitting back, hand gestures (pointing is
// one: a gestural cue in a naming task) and touching their face. Clinical training calls these non-verbal
// attending behaviours (face the person, lean in, eye contact, a relaxed body).
//
// This file is the detection itself, apart from the camera and MediaPipe (movement-vision.js turns each camera
// frame into the numbers below), so it can be tested on recorded or simulated frames. Each frame:
//   { t,                                  seconds
//     face: { yaw, pitch, roll,           degrees, head pose from MediaPipe's face transform
//             distance,                   the face's distance from the camera (any unit; only ratios are used)
//             box: { x0, y0, x1, y1 } }   the face in the picture, or null when no face is seen
//     hands: [{ center: { x, y }, size, box, pointing }] }   size: wrist to middle knuckle
// Positions are in picture heights (x from 0 to the width/height ratio, y from 0 to 1), so speeds and overlaps
// do not depend on the camera's shape.
//
// Everything is measured against the student's own usual position (the median of the last minute), because
// a webcam sits above, below or beside the screen and every student sits differently.

export const MOVEMENTS = {
  nod: { label: 'Nod' },
  shake: { label: 'Head shake' },
  gesture: { label: 'Hand gesture' },
  point: { label: 'Pointing' },
  touch: { label: 'Touching face' },
};

export const POSTURES = {
  facing: { label: 'Facing the patient' },
  away: { label: 'Looking away' },
  down: { label: 'Looking down' },
  unseen: { label: 'Not in view' },
};

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * Back-and-forth movement of one value (pitch for nods, yaw for shakes). Each swing runs from one turning point
 * to the next: the value has come back `turn` degrees from its extreme, or it has stayed at the extreme for
 * `settle` seconds (the last swing of a nod ends at rest).
 *
 * A movement is a short run of swings standing on its own: the first at least `min` degrees (and clearly more
 * than the value's recent jitter: talking bobs the head ±2° several times a second), the rest at least half of
 * the first, each between `fast` and `slow` seconds long, `swings` to `maxSwings` of them, and then stillness for
 * `confirm` seconds. Talking keeps moving, so its swings never stand on their own; a slow look down at notes and
 * back has swings that are too slow.
 */
export class Oscillation {
  constructor({ min = 5, max = 30, turn = 2, fast = 0.1, slow = 0.75, swings = 2, maxSwings = 10, gap = 0.4, settle = 0.25, confirm = 0.6, needCross = false, needReturn = false, needDownUp = false, fade = 0.35, busy = 1.8, busyWindow = 4 } = {}) {
    Object.assign(this, { min, max, turn, fast, slow, swings, maxSwings, gap, settle, confirm, needCross, needReturn, needDownUp, fade, busy, busyWindow });
    this.recent = []; // every swing of the last few seconds: { t, amp, dur, move }
    this.pending = null; // a movement waiting for stillness after it: { event, until, moves }
    this.reset();
  }

  reset() {
    this.last = null; // the last turning point (or, at rest, where the value is): { v, t }
    this.dir = 0; // +1 rising, -1 falling, 0 at rest
    this.ext = null; // the extreme of the current swing
    this.points = [];
    this.run = 0;
    this.firstAmp = 0;
    this.amps = [];
    this.pending = null;
  }

  /** v: degrees, t: seconds, center: the usual value (for needCross). Returns { start, end, amplitude } once per movement. */
  push(v, t, center = 0) {
    if (v == null || !Number.isFinite(v)) {
      this.reset();
      return null;
    }
    let out = this.confirmPending(t);
    if (!this.last) {
      this.last = { v, t };
      return out;
    }
    if (this.dir === 0) {
      if (Math.abs(v - this.last.v) > this.turn) {
        this.dir = Math.sign(v - this.last.v);
        this.ext = { v, t, arrive: t, arriveV: v };
      } else if (this.run === 0) {
        // at rest: a swing starts when the value leaves here, so its time moves along
        this.last = { v: this.last.v, t };
      } else if (t - this.last.t > this.gap) {
        this.finish(center, t);
        this.last = { v, t };
      }
      return out;
    }
    // the extreme moves on only when the value goes clearly past it: a head that drifts by a tenth of a degree
    // (or holds perfectly still) has stopped, and its swing must be able to settle
    // `arrive`: when the value first came within a quarter of `min` of the extreme as it stands; a head that
    // creeps on afterwards (noise, a slow drift) finished its swing then, not at the last creep, while a slow,
    // steady movement keeps arriving late (and so is too slow to be a nod)
    if ((v - this.ext.v) * this.dir > 0.2 * this.turn) {
      const near = Math.abs(v - this.ext.arriveV) <= 0.25 * this.min;
      this.ext = { v, t, arrive: near ? this.ext.arrive : t, arriveV: near ? this.ext.arriveV : v };
    } else if ((this.ext.v - v) * this.dir > this.turn) {
      this.swing(this.ext, center, t);
      this.dir = -this.dir;
      this.ext = { v, t, arrive: t, arriveV: v };
    } else if (t - this.ext.t > this.settle) {
      this.swing(this.ext, center, t);
      this.dir = 0;
    }
    return out ?? this.confirmPending(t);
  }

  /**
   * How much the value keeps moving anyway: the median of the last few seconds' quick swings, outside the current
   * run and any movement already found; only when there are several (one glance aside is not jitter).
   */
  background(t) {
    this.recent = this.recent.filter((s) => s.t > t - this.busyWindow);
    const from = this.run ? this.points[0].t : t;
    // jitter is small by nature: a deliberate glance aside (25°) is not part of it
    const amps = this.recent.filter((s) => s.t < from && !s.move && s.dur <= this.slow && s.amp < 2 * this.min).map((s) => s.amp).sort((a, b) => a - b);
    return amps.length >= 4 ? amps[amps.length >> 1] : 0;
  }

  /** One swing has ended at turning point p. */
  swing(p, center, t) {
    const amp = Math.abs(p.v - this.last.v);
    const dur = (p.arrive ?? p.t) - this.last.t;
    const timely = dur >= this.fast && dur <= this.slow && amp <= this.max;
    // a movement waiting to be confirmed is cancelled by more movement of its size after it (the talking that
    // goes on around a clear nod is much smaller)
    if (this.pending && amp >= Math.max(this.min * 0.6, this.pending.size * 0.5)) this.pending.moves++;
    this.recent.push({ t: p.t, amp, dur, move: false });
    // a swing far bigger than the run's own (a clear nod in the middle of talking) starts a run of its own
    const typical = this.run ? [...this.amps].sort((a, b) => a - b)[this.amps.length >> 1] : 0;
    const standsOut = this.run && typical < 1.5 * this.min && amp > 2.2 * typical;
    // later swings may fade (a nod that starts at 10° and ends at 5°, on a real take), but not to nothing
    if (this.run && !standsOut && timely && amp >= Math.max(this.min * 0.6, this.firstAmp * this.fade)) {
      this.run++;
      this.points.push(p);
      this.amps.push(amp);
    } else {
      if (this.run) this.finish(center, t);
      // the first swing is judged against the jitter now known (a run just broken off counts as jitter)
      if (timely && amp >= Math.max(this.min, this.busy * this.background(p.t))) {
        this.points = [this.last, p];
        this.run = 1;
        this.firstAmp = amp;
        this.amps = [amp];
      }
    }
    this.last = p;
  }

  /** The run is over: if it was a movement, it waits for stillness after it (confirmPending). */
  finish(center, t) {
    const run = this.run;
    const points = this.points;
    this.run = 0;
    this.points = [];
    this.firstAmp = 0;
    this.amps = [];
    if (run < this.swings || run > this.maxSwings) return;
    if (this.needCross && !this.crosses(points, center)) return;
    // a nod goes down and comes back up: the run has a falling swing followed by a rising one (raising the head
    // and lowering it again is not a nod; a nod that starts with a small lift still has one)
    if (this.needDownUp && !points.slice(2).some((x, i) => points[i + 1].v < points[i].v && x.v > points[i + 1].v)) return;
    const vs = points.map((x) => x.v);
    // a nod comes back: after its first swing the head returns to within 35% of the movement's size of where the
    // run started or of its usual position (a run can start with the head going up first). A dip that stays half
    // down and drifts back a second later is not one (on a real take: 46% and 37% away)
    const range = Math.max(...vs) - Math.min(...vs);
    if (this.needReturn && !points.slice(2).some((x) => Math.min(Math.abs(x.v - points[0].v), Math.abs(x.v - center)) <= 0.35 * range)) return;
    for (const r of this.recent) if (r.t >= points[0].t) r.move = true;
    const size = Math.max(...points.slice(1).map((x, i) => Math.abs(x.v - points[i].v)));
    this.pending = { event: { start: points[0].t, end: points.at(-1).t, amplitude: Math.max(...vs) - Math.min(...vs) }, until: Math.max(t, points.at(-1).t) + this.confirm, moves: 0, size };
  }

  confirmPending(t) {
    const p = this.pending;
    if (!p || t < p.until) return null;
    this.pending = null;
    return p.moves < 2 ? p.event : null;
  }

  /** The run goes to both sides of the usual value (a head shake), not out and back (a glance). */
  crosses(points, center) {
    const vs = points.map((p) => p.v - center);
    return Math.max(...vs) >= this.min / 3 && Math.min(...vs) <= -this.min / 3;
  }
}

/**
 * A yes/no condition that must hold `enter` seconds to switch on and fail `leave` seconds to switch off,
 * so a moment's flicker changes nothing.
 */
class Hold {
  constructor(enter, leave) {
    Object.assign(this, { enter, leave });
    this.on = false;
    this.since = null;
  }

  push(cond, t) {
    if (cond === this.on) {
      this.since = null;
      return false;
    }
    this.since ??= t;
    if (t - this.since >= (this.on ? this.leave : this.enter)) {
      this.on = cond;
      this.since = null;
      return true;
    }
    return false;
  }
}

export const DEFAULTS = {
  baselineSeconds: 3, // face in view this long before anything is judged
  windowSeconds: 60, // the usual position: the median of this much recent time
  // degrees from the usual head pose; leaning in or back changes the head's angle to the camera by 15-30° while the
  // student still looks at the screen (a real take), so up and down need `leaning` more while they lean
  away: { yaw: 20, down: 16, up: 25, back: 6, leaning: 12, enter: 0.8, leave: 0.4 },
  lean: { closer: 0.88, farther: 1.13, back: 0.04, enter: 1.0, leave: 0.6 }, // distance as a share of the usual
  // a nod is 4-25° down and back up; looking down at notes is further (and held)
  // measured on a real webcam take: nods swing 6-12°; small dips and settling movements 4-5°
  nod: { min: 5, max: 25, turn: 1.5, fast: 0.08, slow: 0.7, swings: 2, maxSwings: 12, gap: 0.4, settle: 0.25, confirm: 0.6, needReturn: true, needDownUp: true },
  shake: { min: 6, max: 45, turn: 2, fast: 0.08, slow: 0.7, swings: 3, maxSwings: 12, gap: 0.4, settle: 0.25, confirm: 0.6, needCross: true },
  // a gesture: hands in view for `seen` s of an episode that has lasted `after` s, having moved across `extent` of
  // the face's height (a real hand near the camera is big and blurs when it moves fast, so it is found in only a
  // part of the frames and its speed in hand sizes is low; how far it went is what tells). An episode ends when
  // no hand has been seen for `leave` s.
  // window: the movement is measured over the last moments, so a hand that came up and now holds still (a point,
  // resting on the chin) is not a gesture for having come up
  // decideAfter: a hand that came up and stays in view without a clear point (pointing at the screen points at the
  // camera, which hides the finger) is judged from the whole episode when it ends or after this long
  gesture: { seen: 0.6, after: 1.2, extent: 0.5, window: 0.7, leave: 1.2, decideAfter: 4, heldSeen: 1.0, pointShare: 0.25 },
  point: { enter: 0.3, leave: 0.5, window: 0.6, share: 0.5 }, // pointing in `share` of the last `window` seconds
  touch: { margin: 0.12, enter: 0.6, leave: 0.5, maxSpeed: 1.2 },
  lostSeconds: 1, // no face this long: not in view
  hold: 2, // a movement stays on the live label this long
};

export class MovementTracker {
  constructor(options = {}) {
    this.o = { ...DEFAULTS, ...options };
    for (const k of ['away', 'lean', 'nod', 'shake', 'gesture', 'point', 'touch']) this.o[k] = { ...DEFAULTS[k], ...(options[k] ?? {}) };
    const o = this.o;
    this.history = []; // { t, yaw, pitch, distance } for the usual position
    this.base = null;
    this.baseAt = -Infinity;
    this.firstFace = null;
    this.nod = new Oscillation(o.nod);
    this.shake = new Oscillation(o.shake);
    this.awayHold = new Hold(o.away.enter, o.away.leave);
    this.downHold = new Hold(o.away.enter, o.away.leave);
    this.inHold = new Hold(o.lean.enter, o.lean.leave);
    this.backHold = new Hold(o.lean.enter, o.lean.leave);
    this.bout = null; // the hands' current episode in view
    this.pointHold = new Hold(o.point.enter, o.point.leave);
    this.touchHold = new Hold(o.touch.enter, o.touch.leave);
    this.lastHands = null;
    this.lastFace = null; // { t, box }
    this.posture = null; // facing | away | down | unseen
    this.lean = 'usual'; // usual | in | back
    this.segments = []; // { kind: posture or 'in'/'back', start, end }
    this.events = []; // { kind, t, end?, ... }
    this.open = {}; // the open segment per track: posture, lean
    this.live = null; // { kind, until }
    this.lastT = null;
    this.seconds = { tracked: 0, facing: 0, away: 0, down: 0, unseen: 0, in: 0, back: 0 };
  }

  /** The usual head pose and distance: the median of the recent frames with a face, every second. */
  updateBase(t) {
    if (t - this.baseAt < 1 && this.base) return;
    this.baseAt = t;
    const cut = t - this.o.windowSeconds;
    while (this.history.length && this.history[0].t < cut) this.history.shift();
    if (!this.history.length) return;
    this.base = {
      yaw: median(this.history.map((h) => h.yaw)),
      pitch: median(this.history.map((h) => h.pitch)),
      distance: median(this.history.map((h) => h.distance).filter((d) => d > 0)),
    };
  }

  setTrack(track, kind, t) {
    const cur = this.open[track];
    if (cur?.kind === kind) return false;
    if (cur) {
      cur.end = t;
      if (cur.end > cur.start) this.segments.push(cur);
    }
    this.open[track] = kind ? { track, kind, start: t, end: t } : null;
    return true;
  }

  event(kind, t, extra = {}) {
    const e = { kind, t: Math.round(t * 100) / 100, ...extra };
    this.events.push(e);
    this.live = { kind, until: t + this.o.hold };
    return e;
  }

  /** One camera frame. Returns { events, posture, lean, changed, label } or null while the usual position is learned. */
  push(frame) {
    const o = this.o;
    const t = frame.t;
    const dt = this.lastT == null ? 0 : Math.min(0.5, Math.max(0, t - this.lastT));
    this.lastT = t;
    const face = frame.face ?? null;
    const hands = frame.hands ?? [];
    const out = [];
    const before = { posture: this.posture, lean: this.lean, live: this.live?.kind ?? null };

    if (face) {
      this.firstFace ??= t;
      this.lastFace = { t, box: face.box };
      this.history.push({ t, yaw: face.yaw, pitch: face.pitch, distance: face.distance });
      this.updateBase(t);
    }
    // nods and head shakes: fed from the first frame, so they know the head's jitter before anything is judged;
    // not while a hand is on the face, which pulls the face's points around (a false nod on a real take)
    const center = this.base ?? { yaw: face?.yaw ?? 0, pitch: face?.pitch ?? 0 };
    const faceBox = face?.box ?? (this.lastFace && t - this.lastFace.t < 2 ? this.lastFace.box : null);
    // only a hand that stays on the face: a hand "seen" on the face for one frame (a phantom, during a fast head
    // shake on the bench) must not wipe out the shake
    if (Boolean(faceBox) && hands.some((h) => overlaps(h, faceBox, o.touch.margin))) this.handFaceSince ??= t;
    else this.handFaceSince = null;
    const handOnFace = this.handFaceSince != null && t - this.handFaceSince >= 0.25;
    const head = face && !handOnFace ? face : null;
    const nod = this.nod.push(head ? head.pitch : null, t, center.pitch);
    const shake = this.shake.push(head ? head.yaw : null, t, center.yaw);
    const ready = this.firstFace != null && t - this.firstFace >= o.baselineSeconds && this.base;
    if (!ready) return null;

    // ---- where the head points, against the usual ----
    let posture;
    if (!face) {
      posture = t - (this.lastFace?.t ?? -Infinity) >= o.lostSeconds ? 'unseen' : (this.posture ?? 'facing');
    } else {
      const dy = face.yaw - this.base.yaw;
      const dp = face.pitch - this.base.pitch;
      const a = o.away;
      const k = (on) => (on ? a.back : 0); // once away, it takes coming back a little further to count as facing
      const leaning = this.lean !== 'usual' ? a.leaning : 0;
      const side = Math.abs(dy) > a.yaw - k(this.awayHold.on);
      const down = dp < -(a.down + leaning - k(this.downHold.on));
      const up = dp > a.up + leaning - k(this.awayHold.on);
      this.awayHold.push(side || up, t);
      this.downHold.push(down && !side, t);
      posture = this.awayHold.on ? 'away' : this.downHold.on ? 'down' : 'facing';
    }
    this.posture = posture;
    this.setTrack('posture', posture, t);

    // ---- leaning in / sitting back: the face's distance against the usual ----
    if (face && this.base.distance && face.distance > 0) {
      const r = face.distance / this.base.distance;
      const L = o.lean;
      this.inHold.push(r < L.closer + (this.inHold.on ? L.back : 0), t);
      this.backHold.push(r > L.farther - (this.backHold.on ? L.back : 0), t);
      this.lean = this.inHold.on ? 'in' : this.backHold.on ? 'back' : 'usual';
    } else if (!face && posture === 'unseen') this.lean = 'usual';
    this.setTrack('lean', this.lean === 'usual' ? null : this.lean, t);

    // ---- nods and head shakes (found above) ----
    const r2 = (x) => Math.round(x * 100) / 100;
    if (nod) out.push(this.event('nod', t, { amplitude: Math.round(nod.amplitude * 10) / 10, start: r2(nod.start), end: r2(nod.end) }));
    if (shake) out.push(this.event('shake', t, { amplitude: Math.round(shake.amplitude * 10) / 10, start: r2(shake.start), end: r2(shake.end) }));

    // ---- hands: each time they come into view is one episode, judged as it goes: on the face (touch), the
    // index finger out (pointing), or a second or more of real movement (a gesture). Bringing a hand up to the
    // chin or into a point is movement too, so a gesture is only called once the hand has moved for a while.
    const box = face?.box ?? (this.lastFace && t - this.lastFace.t < 2 ? this.lastFace.box : null);
    let pointing = false;
    let touching = false;
    for (const h of hands) {
      const prev = this.lastHands?.hands?.length ? nearest(this.lastHands.hands, h) : null;
      const gapT = this.lastHands ? t - this.lastHands.t : 0;
      h.speed = prev && gapT > 0 && gapT < 0.5 ? Math.hypot(h.center.x - prev.center.x, h.center.y - prev.center.y) / Math.max(h.size, 0.02) / gapT : 0;
      // smoothed over a few frames (the tracker jitters)
      h.speedSmooth = prev?.speedSmooth != null ? prev.speedSmooth * 0.65 + h.speed * 0.35 : h.speed;
      const onFace = box && overlaps(h, box, o.touch.margin);
      if (onFace && h.speedSmooth < o.touch.maxSpeed) touching = true;
      if (h.pointing && !onFace) pointing = true;
    }
    if (hands.length) this.lastHands = { t, hands };
    else if (this.lastHands && t - this.lastHands.t > 0.5) this.lastHands = null;
    // the finger shape flickers from frame to frame: pointing is judged over the last moments
    this.pointFrames = (this.pointFrames ?? []).filter((x) => x.t > t - o.point.window);
    if (hands.length) this.pointFrames.push({ t, on: pointing });
    const pointShare = this.pointFrames.length ? this.pointFrames.filter((x) => x.on).length / this.pointFrames.length : 0;
    this.touchHold.push(touching, t);
    this.pointHold.push(pointShare >= o.point.share && !touching, t);
    if (hands.length) {
      this.bout ??= { start: t, seen: t, visible: 0, track: [], x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, frames: 0, pointed: 0, onFace: 0 };
      const b = this.bout;
      if (t - b.seen < 0.5) b.visible += dt;
      b.seen = t;
      b.frames++;
      if (pointing) b.pointed++;
      if (box && hands.some((h) => overlaps(h, box, o.touch.margin))) b.onFace++;
      for (const h of hands) {
        b.track.push({ t, x: h.center.x, y: h.center.y });
        b.x0 = Math.min(b.x0, h.center.x);
        b.x1 = Math.max(b.x1, h.center.x);
        b.y0 = Math.min(b.y0, h.center.y);
        b.y1 = Math.max(b.y1, h.center.y);
      }
      b.track = b.track.filter((p) => p.t >= t - o.gesture.window);
    }
    const bout = this.bout;
    if (bout) {
      // how far the hands went, in face heights (the body's own scale), else in hand sizes
      const scale = box ? box.y1 - box.y0 : Math.max(0.05, ...hands.map((h) => h.size));
      const xs = bout.track.map((p) => p.x), ys = bout.track.map((p) => p.y);
      const extent = xs.length ? Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / scale : 0;
      const onFace = Boolean(box) && hands.some((h) => overlaps(h, box, o.touch.margin));
      if (this.touchHold.on && !bout.touch) bout.touch = out.push(this.event('touch', t)) && this.events.at(-1);
      if (this.pointHold.on && !bout.point && !this.touchHold.on) bout.point = out.push(this.event('point', t)) && this.events.at(-1);
      const g = o.gesture;
      // an episode that has been pointing for a good part of it is left to the whole-episode judgment below: the
      // finger's reading can flicker on a held point (more so with the low hand-detection thresholds that real,
      // blurred hands need), and lowering the hand after a point is not a gesture
      const pointedSoFar = bout.frames ? bout.pointed / bout.frames : 0;
      if (!bout.gesture && !bout.point && !bout.touch && !onFace && pointShare < 0.3 && pointedSoFar < g.pointShare && bout.visible >= g.seen && t - bout.start >= g.after && extent >= g.extent) {
        bout.gesture = out.push(this.event('gesture', t)) && this.events.at(-1);
      }
      // a hand that came up into view and stayed (no clear point, not on the face): judged from the whole episode
      // once it ends or has lasted `decideAfter`
      const ended = t - bout.seen > g.leave;
      const whole = Math.max(bout.x1 - bout.x0, bout.y1 - bout.y0) / scale;
      if (!bout.gesture && !bout.point && !bout.touch && (ended || t - bout.start >= g.decideAfter) && bout.visible >= g.heldSeen && whole >= g.extent && bout.onFace < bout.frames / 2) {
        const kind = bout.pointed / bout.frames >= g.pointShare ? 'point' : 'gesture';
        bout[kind] = out.push(this.event(kind, t)) && this.events.at(-1);
      }
      // a touch ends when the hand leaves the face; the episode ends once no hand has been seen for a moment
      if (bout.touch && !this.touchHold.on && bout.touch.end == null) bout.touch.end = Math.round(t * 100) / 100;
      if (ended) {
        for (const k of ['touch', 'point', 'gesture']) if (bout[k] && bout[k].end == null) bout[k].end = Math.round(bout.seen * 100) / 100;
        this.bout = null;
      }
    }

    // ---- time in each state ----
    this.seconds.tracked += dt;
    this.seconds[posture] += dt;
    if (this.lean !== 'usual') this.seconds[this.lean] += dt;
    if (this.live && t > this.live.until) this.live = null;
    const changed = before.posture !== this.posture || before.lean !== this.lean || (this.live?.kind ?? null) !== before.live || out.length > 0;
    return { events: out, posture: this.posture, lean: this.lean, changed, label: this.label() };
  }

  /** What the live label shows: a movement just made, else where they are looking and leaning. */
  label() {
    if (this.live) return { kind: this.live.kind, text: MOVEMENTS[this.live.kind].label };
    if (this.posture !== 'facing') return { kind: this.posture, text: POSTURES[this.posture].label };
    if (this.lean === 'in') return { kind: 'in', text: 'Leaning in' };
    if (this.lean === 'back') return { kind: 'back', text: 'Sitting back' };
    return { kind: 'facing', text: POSTURES.facing.label };
  }

  /** The session so far: seconds in each state, how many of each movement, the timeline. */
  summary() {
    const seg = [...this.segments, ...Object.values(this.open).filter(Boolean).map((s) => ({ ...s, end: this.lastT ?? s.end }))].filter((s) => s.end > s.start);
    const counts = Object.fromEntries(Object.keys(MOVEMENTS).map((k) => [k, this.events.filter((e) => e.kind === k).length]));
    const r = (x) => Math.round(x * 10) / 10;
    const tracked = this.seconds.tracked;
    return {
      seconds: Object.fromEntries(Object.entries(this.seconds).map(([k, v]) => [k, r(v)])),
      share: { facing: tracked ? this.seconds.facing / tracked : null, away: tracked ? (this.seconds.away + this.seconds.down) / tracked : null, in: tracked ? this.seconds.in / tracked : null },
      counts,
      events: this.events.map((e) => ({ ...e })),
      segments: seg.map((s) => ({ track: s.track, kind: s.kind, start: Math.round(s.start * 100) / 100, end: Math.round(s.end * 100) / 100 })),
    };
  }
}

/** The hand in the previous frame nearest this one (the same hand, as far as the tracker can tell). */
function nearest(prev, h) {
  let best = null;
  let d = Infinity;
  for (const p of prev) {
    const x = Math.hypot(p.center.x - h.center.x, p.center.y - h.center.y);
    if (x < d) {
      d = x;
      best = p;
    }
  }
  return d < 0.25 ? best : null;
}

/** The hand is on the face: its centre inside the face box grown by `margin` of the face's size. */
function overlaps(h, box, margin) {
  const w = box.x1 - box.x0, ht = box.y1 - box.y0;
  const x0 = box.x0 - w * margin, x1 = box.x1 + w * margin, y0 = box.y0 - ht * margin, y1 = box.y1 + ht * margin;
  const hb = h.box ?? { x0: h.center.x, x1: h.center.x, y0: h.center.y, y1: h.center.y };
  const ix = Math.max(0, Math.min(x1, hb.x1) - Math.max(x0, hb.x0));
  const iy = Math.max(0, Math.min(y1, hb.y1) - Math.max(y0, hb.y0));
  const handArea = Math.max(1e-6, (hb.x1 - hb.x0) * (hb.y1 - hb.y0));
  const inside = h.center.x > x0 && h.center.x < x1 && h.center.y > y0 && h.center.y < y1;
  return inside || (ix * iy) / handArea > 0.35;
}
