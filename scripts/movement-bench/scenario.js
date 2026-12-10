// The movements the 3D test person performs (scripts/movement-bench.mjs), with what the tracker must report.
// Each step: [from, to, kind, options]; the pose at time t comes from poseAt(t). Angles in degrees: pitch < 0 is
// the head going down, yaw > 0 turns it toward the picture's right; lean: the camera's distance (1 = usual);
// hand: null (down, out of view) or { at: 'chest' | 'chin' | 'point', fingers: 'open' | 'point', amount: 0-1
// (how far up), dx, dy (cm, a gesture's movement) }.
//
// expect: what the tracker must say about the step. event: exactly one event of that kind between its start
// and 2.2 s after its end (a nod counts once the head has stayed still); posture / lean: that state through the step's middle (its hold), facing and usual
// outside every such step; none: no event at all.

const bump = (u) => Math.sin(Math.PI * Math.min(1, Math.max(0, u))); // 0 → 1 → 0
const ramp = (t, a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)));
const smooth = (u) => u * u * (3 - 2 * u);
/** 0 → 1 over `rise` s from a, hold, 1 → 0 over `fall` s up to b */
const hold = (t, a, b, rise = 0.5, fall = rise) => smooth(ramp(t, a, a + rise)) * (1 - smooth(ramp(t, b - fall, b)));

export function scenario({ speed = 1, size = 1 } = {}) {
  // speed > 1: faster movements (nods and shakes); size: their amplitude
  const S = [];
  let t = 0;
  const still = (d) => {
    S.push([t, t + d, 'still', { expect: { none: true } }]);
    t += d;
  };
  const step = (d, kind, opts) => {
    S.push([t, t + d, kind, opts]);
    t += d;
  };
  still(6);
  step(0.7 / speed, 'nod', { pitch: -8 * size, expect: { event: 'nod' } });
  still(2.3);
  step(1.65 / speed, 'nods', { pitch: -5 * size, n: 3, expect: { event: 'nod' } });
  still(2.4);
  step(8, 'talk', { expect: { none: true } });
  still(2);
  step(4, 'down', { pitch: -26, expect: { posture: 'down', none: 'nod' } });
  still(3);
  step(3, 'aside', { yaw: 30, expect: { posture: 'away' } });
  still(2);
  step(0.8, 'glance', { yaw: -25, expect: { none: true } });
  still(2.2);
  step(1.6 / speed, 'shake', { yaw: 12 * size, expect: { event: 'shake' } });
  still(2.4);
  step(4, 'lean-in', { lean: 0.82, expect: { lean: 'in' } });
  still(3);
  step(4, 'sit-back', { lean: 1.2, expect: { lean: 'back' } });
  still(3);
  step(4, 'gesture', { hand: { at: 'chest', fingers: 'open' }, expect: { event: 'gesture' } });
  still(3);
  step(4, 'point', { hand: { at: 'point', fingers: 'point' }, expect: { event: 'point' } });
  still(3);
  step(4.5, 'touch', { hand: { at: 'chin', fingers: 'open' }, expect: { event: 'touch' } });
  still(3.5);
  return { steps: S, duration: t };
}

/** The pose at time t (seconds) of a scenario. */
export function poseAt(sc, t) {
  const p = { pitch: 0, yaw: 0, tilt: 0, lean: 1, hand: null };
  // a tiny constant sway, as a real person never holds perfectly still
  p.pitch += 0.4 * Math.sin(2 * Math.PI * 0.31 * t);
  p.yaw += 0.5 * Math.sin(2 * Math.PI * 0.23 * t + 1);
  for (const [a, b, kind, o] of sc.steps) {
    if (t < a || t > b) continue;
    const u = (t - a) / (b - a);
    if (kind === 'nod') p.pitch += o.pitch * bump(u);
    else if (kind === 'nods') p.pitch += o.pitch * bump((u * o.n) % 1);
    else if (kind === 'talk') {
      // the head bobs a little while talking: 2-4 Hz, about ±2°
      p.pitch += 1.6 * Math.sin(2 * Math.PI * 2.3 * t) + 0.8 * Math.sin(2 * Math.PI * 3.7 * t + 1);
      p.yaw += 1.8 * Math.sin(2 * Math.PI * 1.7 * t + 2) + 0.9 * Math.sin(2 * Math.PI * 3.1 * t);
      p.tilt += 1.2 * Math.sin(2 * Math.PI * 1.1 * t);
    } else if (kind === 'down') p.pitch += o.pitch * hold(t, a, b, 0.5, 0.5);
    else if (kind === 'aside') p.yaw += o.yaw * hold(t, a, b, 0.4, 0.4);
    else if (kind === 'glance') p.yaw += o.yaw * hold(t, a, b, 0.25, 0.25);
    else if (kind === 'shake') p.yaw += o.yaw * Math.sin(2 * Math.PI * 2 * u) * Math.min(1, u * 6, (1 - u) * 6); // two side-to-side cycles
    else if (kind === 'lean-in' || kind === 'sit-back') p.lean = 1 + (o.lean - 1) * hold(t, a, b, 0.6, 0.6);
    else if (o.hand) {
      const amount = hold(t, a, b, 0.6, 0.6);
      const moving = o.hand.at === 'chest' ? amount : 0;
      p.hand = { ...o.hand, amount, dx: moving * 10 * Math.sin(2 * Math.PI * 1.2 * (t - a)), dy: moving * 3 * Math.sin(2 * Math.PI * 2.4 * (t - a)) };
    }
  }
  return p;
}
