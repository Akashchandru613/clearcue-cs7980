// What the AI reads (analysis.js): one detailed record of the session, with the totals and then everything in time
// order: the words and the silences between them, the patient's state, the student's nods, gestures, gaze, leaning
// and facial expression, the task's cards, cues, hints and outcomes, the tips shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionRecord, ANALYSIS_INSTRUCTION, ANALYSIS_SCHEMA } from '../../analysis.js';
import { RUBRIC } from '../../public/js/rubric.js';

// a short naming session, every time in session milliseconds (as the page stores them)
const sub = {
  studentName: 'Ana Lopez',
  assignmentTitle: 'Week 3: object naming',
  session: { durationS: 95, patient: 'Maria', task: 'Object naming' },
  evidence: {
    session: { profile: { name: 'Maria', summary: "severe Broca's (non-fluent) aphasia" }, taskLabel: 'Object naming', backend: 'vertex' },
    turns: [
      { role: 'learner', source: 'speech', text: 'Hi Maria, how are you feeling today?', startedAt: 4000, pace: { syllablesPerSecond: 3.8, speechSeconds: 2.6 } },
      { role: 'patient', text: 'Tired... head... fog.', startedAt: 7200, endedAt: 11000, emotionCode: 4 },
      { role: 'learner', source: 'speech', text: "That sounds hard. Let's look at a picture together. What is this?", startedAt: 14500, pace: { syllablesPerSecond: 5.1, speechSeconds: 3.1 } },
      { role: 'patient', text: 'sh... sh...', startedAt: 19000, endedAt: 21000, emotionCode: 6, interrupted: true },
      { role: 'learner', source: 'speech', text: 'It starts with sh.', startedAt: 20500 },
      { role: 'learner', source: 'speech', text: 'Shirt?', startedAt: 22500 },
      { role: 'patient', text: 'Shirt.', startedAt: 26000, endedAt: 27500, emotionCode: 2 },
      { role: 'learner', source: 'speech', text: '   ', startedAt: 30000 },
    ],
    events: [
      { t: 13000, type: 'task_start', taskId: 'naming' },
      { t: 13500, type: 'stimulus', taskId: 'naming', itemId: 'shirt', target: 'shirt' },
      { t: 20000, type: 'interrupted', turn: 3 },
      { t: 20200, type: 'hint', itemId: 'shirt', n: 2, cueType: 'phonemic' },
      { t: 21000, type: 'cue', cueType: 'phonemic', itemId: 'shirt' },
      { t: 16000, type: 'coach_prompt', kind: 'pace', text: 'Try speaking a little more slowly.' },
      { t: 29000, type: 'item_outcome', itemId: 'shirt', outcome: 'correct_cued', cues: 1 },
      { t: 25000, type: 'playback_start', turn: 6 }, // noise: never in the record
    ],
    taskEvidence: [{ itemId: 'shirt', target: 'shirt', outcome: 'correct_cued', cues: [{ type: 'phonemic', t: 21000 }], hints: [{ n: 2 }], patientResponse: 'sh... sh... / Shirt.' }],
    stats: { learnerTurns: 4, patientTurns: 3, interruptions: 1, cues: 1 },
    movements: {
      counts: { nod: 2, shake: 0, gesture: 1, point: 0, touch: 1 },
      share: { facing: 0.81, away: 0.12, in: 0.2 },
      events: [
        { kind: 'nod', t: 9800, start: 8900, end: 9600 },
        { kind: 'gesture', t: 16500 },
        { kind: 'nod', t: 28100, start: 27200, end: 27900 },
        { kind: 'touch', t: 40000, end: 44000 },
      ],
      segments: [
        { track: 'posture', kind: 'facing', start: 3000, end: 31000 },
        { track: 'posture', kind: 'away', start: 31000, end: 35500 },
        { track: 'posture', kind: 'down', start: 50000, end: 50400 }, // under a second: left out
        { track: 'lean', kind: 'in', start: 8000, end: 18000 },
      ],
    },
    expressions: {
      trackedSeconds: 90,
      seconds: { neutral: 70, happy: 12, sad: 0, angry: 8, fearful: 0, surprised: 0, disgusted: 0 },
      segments: [
        { emotion: 'neutral', start: 3000, end: 9000 },
        { emotion: 'happy', start: 9000, end: 13000 },
        { emotion: 'angry', start: 22000, end: 22600 }, // under a second: left out
        { emotion: 'angry', start: 33000, end: 41000 },
      ],
    },
  },
};

test('the record: totals first, then every kind of detail in time order', () => {
  const text = sessionRecord(sub);
  const lines = text.split('\n');
  const timeline = lines.slice(lines.indexOf('Timeline (session time):') + 1);
  const at = (re) => {
    const i = timeline.findIndex((l) => re.test(l));
    assert.ok(i >= 0, `missing: ${re}\n${text}`);
    return i;
  };

  // totals
  assert.match(text, /Patient \(simulated\): Maria, severe Broca's \(non-fluent\) aphasia\./);
  assert.match(text, /4 student turns, 3 patient turns/);
  assert.match(text, /speaking pace: 4\.4 syllables a second on average over 2 spoken turns; 1 turn fast/);
  assert.match(text, /After the patient finished, the student spoke again after 3\.5 s \(median\)/);
  assert.match(text, /spoke over the patient once; 1 cue logged; 1 tip shown to the student\./);
  assert.match(text, /facing the patient 81% .* looking away or down 12%, leaning in 20%; 2 nods, 0 head shakes, 1 hand gesture, pointing 0 times, touching the face once\./);
  assert.match(text, /Facial expression \(estimate\) over 90 s with the face in view: neutral 78%, happy 13%, angry 9%/);
  assert.match(text, /- shirt: correct after a cue; cues: phonemic at 00:21; 1 hint opened; Maria said "sh\.\.\. sh\.\.\. \/ Shirt\."$/m);

  // the words, the silences, the patient's state
  assert.match(timeline[at(/Student: "Hi Maria, how are you feeling today\?"/)], /^\[00:04\] .*\(3\.8 syllables\/s\)$/);
  assert.match(timeline[at(/Maria \[looks sad\]: "Tired\.\.\. head\.\.\. fog\."/)], /^\[00:07\]/);
  assert.match(timeline[at(/That sounds hard/)], /about 3\.5 s after Maria finished; 5\.1 syllables\/s, fast/);
  assert.match(timeline[at(/Maria \[looks frustrated with speech\]: "sh\.\.\. sh\.\.\."/)], /cut off when the student spoke/);
  assert.match(timeline[at(/"It starts with sh\."/)], /while Maria was still speaking/);
  assert.match(timeline[at(/"Shirt\?"/)], /again 2 s after their last line, before Maria answered/);
  at(/Maria \[looks happy\]: "Shirt\."/);
  assert.ok(!/Student: "\s*"/.test(text), 'an empty line is left out');

  // the camera: nods (when they began), a gesture, touching the face, gaze, leaning, expression
  assert.match(timeline[at(/Student nods\./)], /^\[00:09\]/);
  at(/\[00:17\] Student gestures with a hand\./);
  at(/\[00:40\] Student touches their face \(for 4 s\)\./);
  at(/\[00:31\] Student looks away from the patient for 4\.5 s\./);
  at(/\[00:08\] Student leans in toward the patient for 10 s\./);
  at(/\[00:09\] Student's face looks happy \(smiling\) for 4 s \(estimate\)\./);
  at(/\[00:33\] Student's face looks angry for 8 s \(estimate\)\./);
  assert.ok(!/looks down/.test(text) && !/for 0\.6 s/.test(text), 'moments under a second are left out');
  assert.ok(!/looks neutral/.test(text) && !/facing the patient for/.test(text), 'the usual state is not repeated');

  // the task
  at(/\[00:13\] Task started: Object naming\./);
  at(/Picture card shown to Maria: shirt\./);
  at(/The student opened hint 2 for shirt \(a phonemic cue\) in their task panel\./);
  at(/\[00:21\] The student logged a phonemic cue for shirt\./);
  at(/\[00:29\] The student recorded shirt: correct after a cue\./);
  at(/The student spoke over Maria, who stopped\./);
  at(/Tip shown to the student: "Try speaking a little more slowly\."$/);
  assert.ok(!/playback/.test(text), 'technical events stay out');

  // in time order
  const times = timeline.map((l) => /^\[(\d\d):(\d\d)\]/.exec(l)).filter(Boolean).map((m) => Number(m[1]) * 60 + Number(m[2]));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test('the record without a camera or a task still reads, and says so', () => {
  const text = sessionRecord({ studentName: 'B', assignmentTitle: 'Chat', session: { durationS: 20 }, evidence: { session: { profile: { name: 'Ben' } }, turns: [{ role: 'learner', text: 'Hello Ben', startedAt: 1000 }] } });
  assert.match(text, /Camera: no movement tracking for this session\./);
  assert.match(text, /\[00:01\] Student: "Hello Ben"/);
  assert.ok(!/Task items/.test(text));
});

test('the instructions carry the whole rubric and how to read the camera notes; the answer covers every skill', () => {
  for (const c of RUBRIC) assert.ok(ANALYSIS_INSTRUCTION.includes(`- ${c.id} (${c.label}): ${c.look}`), c.id);
  assert.match(ANALYSIS_INSTRUCTION, /right only about 60% of the time/);
  assert.match(ANALYSIS_INSTRUCTION, /Grade the STUDENT, never the patient/);
  assert.deepEqual(ANALYSIS_SCHEMA.properties.criteria.items.properties.id.enum, RUBRIC.map((c) => c.id));
});
