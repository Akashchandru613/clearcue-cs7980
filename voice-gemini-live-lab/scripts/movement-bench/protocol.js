// The webcam take (scripts/movement-bench.mjs record): what the person is asked to do and when, and what the
// tracker must report for each step (the same shape as the synthetic scenario, scenario.js). People react a
// moment after an instruction appears, so the checks allow for it (movement-bench.mjs score, `human`).
export const PROTOCOL = [
  [10, 'still', 'Sit as you would in a session and look at the screen.', { none: true }],
  [4, 'nod', 'Nod once, as if agreeing.', { event: 'nod' }],
  [5, 'still', 'Keep looking at the screen.', { none: true }],
  [5, 'nods', 'Nod three times, small and quick.', { event: 'nod' }],
  [5, 'still', 'Keep looking at the screen.', { none: true }],
  [9, 'talk', 'Say out loud what you had for breakfast, looking at the screen.', { none: true }],
  [4, 'still', 'Keep looking at the screen.', { none: true }],
  [6, 'down', 'Look down at your desk as if reading notes. Look up again when this changes.', { posture: 'down', none: 'nod' }],
  [5, 'still', 'Look at the screen again.', { none: true }],
  [5, 'aside', 'Look away to one side. Look back when this changes.', { posture: 'away' }],
  [5, 'still', 'Look at the screen again.', { none: true }],
  [4, 'glance', 'Glance quickly to the side and straight back.', { none: true }],
  [5, 'still', 'Keep looking at the screen.', { none: true }],
  [4, 'shake', 'Shake your head “no”.', { event: 'shake' }],
  [5, 'still', 'Keep looking at the screen.', { none: true }],
  [6, 'lean-in', 'Lean in toward the screen and stay there.', { lean: 'in' }],
  [5, 'still', 'Sit as before.', { none: true }],
  [6, 'sit-back', 'Sit back in your chair and stay there.', { lean: 'back' }],
  [5, 'still', 'Sit as before.', { none: true }],
  [6, 'gesture', 'Raise a hand and gesture as if explaining (show how big something is).', { event: 'gesture' }],
  [5, 'still', 'Put your hand down, out of view.', { none: true }],
  // pointing at the screen points at the camera, which hides the finger: it may count as a gesture (scored so)
  [5, 'point', 'Point at the screen with one finger and hold it.', { event: 'point' }],
  [5, 'still', 'Put your hand down, out of view.', { none: true }],
  [6, 'touch', 'Rest your chin or cheek on your hand.', { event: 'touch' }],
  [6, 'still', 'Put your hand down and look at the screen. Done in a moment.', { none: true }],
];

/** The protocol as timed steps: { from, to, kind, text, expect }. */
export function protocolSteps() {
  let t = 0;
  return PROTOCOL.map(([d, kind, text, expect]) => {
    const s = { from: t, to: t + d, kind, text, expect };
    t += d;
    return s;
  });
}
