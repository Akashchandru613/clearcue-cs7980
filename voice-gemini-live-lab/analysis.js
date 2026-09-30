// What the AI reads to grade a student's session (server.js analyzeSession, for classroom.js): the session written
// out as one detailed timeline. It has what was said, by whom and when, with the silences between turns. It has the
// student's nods, head shakes, hand gestures, pointing, touching the face, gaze, leaning and facial expression, from
// the camera. It has the patient's state, the picture cards, cues, hints and outcomes, and the tips the student was
// shown. It starts with the session's totals. Also: the instructions with the rubric, and the shape of the answer.
// The model reads this record; the video stays on our server for the instructor (ANALYSIS_VIDEO=1 adds it).
import { RUBRIC } from './public/js/rubric.js';

export const ANALYSIS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    criteria: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING', enum: RUBRIC.map((c) => c.id) },
          score: { type: 'INTEGER' },
          observed: { type: 'BOOLEAN' },
          rationale: { type: 'STRING' },
          moments: { type: 'ARRAY', items: { type: 'OBJECT', properties: { at: { type: 'STRING' }, note: { type: 'STRING' } }, required: ['at', 'note'] } },
        },
        required: ['id', 'score', 'observed', 'rationale'],
      },
    },
    strengths: { type: 'ARRAY', items: { type: 'STRING' } },
    improvements: { type: 'ARRAY', items: { type: 'STRING' } },
    feedbackDraft: { type: 'STRING' },
    caveats: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['summary', 'criteria', 'strengths', 'improvements', 'feedbackDraft'],
};

export const ANALYSIS_INSTRUCTION = `You are an experienced clinical educator in speech-language pathology grading a student clinician's practice session with a simulated patient who has aphasia (an AI patient shown as an avatar). You get a detailed record of the session: its totals, then a timeline of everything that happened, with session times (mm:ss).

Grade the STUDENT, never the patient. Score each skill of the rubric from 0 to 10:
${RUBRIC.map((c) => `- ${c.id} (${c.label}): ${c.look}`).join('\n')}

Scale: 9-10 consistently excellent; 7-8 good with small lapses; 5-6 adequate but uneven; 3-4 frequent problems; 0-2 harmful or absent. Set observed to false (score 0) only when the session gave no chance to show the skill, for example cueing when the patient never got stuck, or task administration in a free conversation.

How to read the record:
- The student's lines carry how long after the patient finished they spoke, and their speaking pace (4.6 syllables a second or more is fast for this patient). A time on a line is when the words were transcribed, a moment after the speaker started, so the gaps are approximate.
- The patient's lines carry how the patient looks at that moment (sad, frustrated with speech...) and whether the student cut them off.
- The nonverbal notes come from the student's webcam, measured automatically: gaze (looking away or down, out of view), leaning, nods, head shakes and hand movements are fairly reliable. The camera cannot tell what the student was looking at, only that their head turned. The facial expression is an estimate that is right only about 60% of the time and often calls an unclear face neutral: never rest a judgment on one expression note; look for patterns that agree with the words and the timing.
- Cues and outcomes are what the student logged in the task panel; hints are cue texts the student opened for themselves. A picture card is what the patient was shown.
- The transcript is automatic and mishears both speakers, the patient's distorted speech most of all.

Rules:
- Ground every judgment in the record: quote short phrases and give the session time (mm:ss) of each moment.
- Judge the nonverbal skill from the nonverbal notes (eye contact and facing the patient, posture and leaning in, nods, gestures that help, a calm and warm face) and say in caveats that it rests on automatic camera tracking.
- The patient is simulated: never blame the student for the patient's odd replies, technical glitches or transcription errors.
- A patient with aphasia needs time: a long silence after a question is usually good; interrupting, rushing, asking again before the patient could answer, or saying the word for the patient is not.
- Be fair, specific and constructive.

Also write feedbackDraft: a short note of 4 to 8 sentences to the student ("you"), warm and specific, with the main strengths and the one or two things to work on first. The instructor edits it before the student sees it. In caveats, say what limited your analysis (a very short session, little camera tracking, technical problems).`;

const FEELING = ['', 'uncomfortable', 'happy', 'in pain', 'sad', 'angry', 'frustrated with speech', 'thinking', 'apologetic', 'crying with frustration'];
const OUTCOME = { correct: 'correct on their own', correct_cued: 'correct after a cue', error: 'an error or paraphasia', no_response: 'no response', count: 'a count' };
const CUE = { semantic: 'semantic', phonemic: 'phonemic', sentence: 'sentence-completion', gestural: 'gestural', written: 'written', repetition: 'repetition model', wait: 'extra wait time' };
const POSTURE = { away: 'looks away from the patient', down: 'looks down, away from the screen', unseen: "is out of the camera's view" };
const MOVE = { nod: 'nods', shake: 'shakes their head', gesture: 'gestures with a hand', point: 'points' };
const EXPRESSION = { happy: 'happy (smiling)', sad: 'sad', angry: 'angry', fearful: 'afraid', surprised: 'surprised', disgusted: 'disgusted' };
const MAX_LINES = 900;

const clock = (ms) => {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const secs = (ms) => `${Math.round(Math.max(0, Number(ms) || 0) / 100) / 10} s`;
const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : 'unknown');
const said = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const num = (x) => Number.isFinite(Number(x));
const many = (n, word, words = `${word}s`) => `${n} ${n === 1 ? word : words}`;
const times = (n) => (n === 1 ? 'once' : `${n} times`);
/** A sentence's end: no full stop after a closing quote. */
const end = (text) => (/[".!?]$/.test(text) ? text : `${text}.`);

/** The session as the model reads it: totals, then everything in time order. */
export function sessionRecord(sub) {
  const ev = sub.evidence ?? {};
  const profile = ev.session?.profile ?? {};
  const patient = profile.name ?? sub.session?.patient ?? 'The patient';
  const turns = (ev.turns ?? []).filter((t) => said(t.text) && num(t.startedAt)).sort((a, b) => a.startedAt - b.startedAt);
  const events = (ev.events ?? []).filter((e) => num(e.t));
  const mv = ev.movements ?? null;
  const ex = ev.expressions ?? null;
  const targets = Object.fromEntries([...(ev.taskEvidence ?? []).map((r) => [r.itemId, r.target]), ...events.filter((e) => e.type === 'stimulus').map((e) => [e.itemId, e.target])]);

  // ---- totals --------------------------------------------------------------------------------------------------
  const head = [
    `Assignment: ${sub.assignmentTitle ?? '—'}`,
    `Patient (simulated): ${patient}${profile.summary ? `, ${profile.summary}` : ''}.`,
    `Task: ${ev.session?.taskLabel ?? sub.session?.task ?? 'conversation'}.`,
    `Session length: ${clock((sub.session?.durationS ?? 0) * 1000)}.`,
    '',
    'Totals:',
  ];
  const learner = turns.filter((t) => t.role === 'learner');
  const paces = learner.map((t) => t.pace?.syllablesPerSecond).filter(num);
  head.push(`- ${learner.length} student turns, ${turns.filter((t) => t.role === 'patient').length} patient turns.`);
  if (paces.length) {
    const fast = paces.filter((p) => p >= 4.6).length;
    head.push(`- Student's speaking pace: ${(paces.reduce((a, b) => a + b, 0) / paces.length).toFixed(1)} syllables a second on average over ${paces.length} spoken turns; ${fast} turn${fast === 1 ? '' : 's'} fast (4.6 or more).`);
  }
  const gaps = gapsAfterPatient(turns);
  if (gaps.length) head.push(`- After the patient finished, the student spoke again after ${secs(median(gaps))} (median), ${secs(Math.min(...gaps))} at the shortest.`);
  const stats = ev.stats ?? {};
  head.push(
    `- The student spoke over the patient ${times(stats.interruptions ?? events.filter((e) => e.type === 'interrupted').length)}; ${many(stats.cues ?? events.filter((e) => e.type === 'cue').length, 'cue')} logged; ${many(events.filter((e) => e.type === 'coach_prompt').length, 'tip')} shown to the student.`,
  );
  if (mv) {
    const c = mv.counts ?? {};
    head.push(
      `- Camera: facing the patient ${pct(mv.share?.facing)} of the tracked time, looking away or down ${pct(mv.share?.away)}, leaning in ${pct(mv.share?.in)}; ${many(c.nod ?? 0, 'nod')}, ${many(c.shake ?? 0, 'head shake')}, ${many(c.gesture ?? 0, 'hand gesture')}, pointing ${times(c.point ?? 0)}, touching the face ${times(c.touch ?? 0)}.`,
    );
  } else head.push('- Camera: no movement tracking for this session.');
  if (ex?.seconds && ex.trackedSeconds) {
    const parts = Object.entries(ex.seconds).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${Math.round((v / ex.trackedSeconds) * 100)}%`);
    head.push(`- Facial expression (estimate) over ${Math.round(ex.trackedSeconds)} s with the face in view: ${parts.join(', ')}.`);
  }
  if (ev.taskEvidence?.length) {
    head.push('', 'Task items, as the student recorded them:');
    for (const r of ev.taskEvidence) {
      const cues = r.cues?.length ? `cues: ${r.cues.map((c) => `${CUE[c.type] ?? c.type} at ${clock(c.t)}`).join(', ')}` : 'no cues';
      head.push(end(`- ${r.target ?? r.itemId}: ${OUTCOME[r.outcome] ?? r.outcome ?? 'no outcome'}; ${cues}${r.hints?.length ? `; ${many(r.hints.length, 'hint')} opened` : ''}${r.patientResponse ? `; ${patient} said "${said(r.patientResponse)}"` : ''}`));
    }
  }

  // ---- the timeline ------------------------------------------------------------------------------------------
  const lines = [];
  const add = (t, text, order) => lines.push({ t: Math.max(0, Math.round(Number(t) || 0)), order, text });
  let prev = null;
  for (const t of turns) {
    if (t.role === 'learner') {
      const notes = [];
      if (prev?.role === 'patient' && num(prev.endedAt)) {
        const gap = t.startedAt - prev.endedAt;
        notes.push(gap >= 0 ? `about ${secs(gap)} after ${patient} finished` : `while ${patient} was still speaking`);
      } else if (prev?.role === 'learner') notes.push(`again ${secs(t.startedAt - prev.startedAt)} after their last line, before ${patient} answered`);
      if (num(t.pace?.syllablesPerSecond)) notes.push(`${t.pace.syllablesPerSecond} syllables/s${t.pace.syllablesPerSecond >= 4.6 ? ', fast' : ''}`);
      if (t.source === 'typed') notes.push('typed, not spoken');
      add(t.startedAt, `Student: "${said(t.text)}"${notes.length ? ` (${notes.join('; ')})` : ''}`, 2);
    } else if (t.role === 'patient') {
      const feeling = FEELING[t.emotionCode] ? ` [looks ${FEELING[t.emotionCode]}]` : '';
      add(t.startedAt, `${patient}${feeling}: "${said(t.text)}"${t.interrupted ? ' (cut off when the student spoke)' : ''}`, 2);
    }
    prev = t;
  }
  for (const e of events) {
    const item = targets[e.itemId] ?? e.target ?? 'the item';
    const text = {
      task_start: () => `Task started: ${ev.session?.taskLabel ?? e.taskId}.`,
      task_complete: () => 'The student marked the task complete.',
      stimulus: () => `Picture card shown to ${patient}: ${e.target}.`,
      stimulus_reshown: () => `The picture card (${item}) was shown again.`,
      hint: () => `The student opened hint ${e.n} for ${item} (a ${CUE[e.cueType] ?? e.cueType} cue) in their task panel.`,
      cue: () => `The student logged a ${CUE[e.cueType] ?? e.cueType} cue${e.itemId ? ` for ${item}` : ''}.`,
      item_outcome: () => `The student recorded ${item}: ${OUTCOME[e.outcome] ?? e.outcome}${e.outcome === 'count' ? ` (${e.count})` : ''}.`,
      interrupted: () => `The student spoke over ${patient}, who stopped.`,
      coach_prompt: () => `Tip shown to the student: "${said(e.text)}"`,
      object_action: () => (e.object ? `${patient} ${String(e.action ?? 'handles').replace(/_/g, ' ')} the ${e.object}.` : null),
      audio_failed: () => `(Technical: ${patient}'s audio failed here; not the student's doing.)`,
      connection_closed: () => '(Technical: the connection closed.)',
    }[e.type]?.();
    if (text) add(e.t, text, 1);
  }
  for (const m of mv?.events ?? []) {
    if (m.kind === 'touch') add(m.t, `Student touches their face${num(m.end) && m.end > m.t + 500 ? ` (for ${secs(m.end - m.t)})` : ''}.`, 3);
    else if (MOVE[m.kind]) add(num(m.start) ? m.start : m.t, `Student ${MOVE[m.kind]}.`, 3);
  }
  for (const s of mv?.segments ?? []) {
    const d = s.end - s.start;
    if (d < 1000) continue;
    if (s.track === 'posture' && POSTURE[s.kind]) add(s.start, `Student ${POSTURE[s.kind]} for ${secs(d)}.`, 3);
    if (s.track === 'lean' && s.kind === 'in') add(s.start, `Student leans in toward the patient for ${secs(d)}.`, 3);
    if (s.track === 'lean' && s.kind === 'back') add(s.start, `Student sits back for ${secs(d)}.`, 3);
  }
  for (const s of ex?.segments ?? []) {
    const d = s.end - s.start;
    if (!EXPRESSION[s.emotion] || d < 1000) continue;
    add(s.start, `Student's face looks ${EXPRESSION[s.emotion]} for ${secs(d)} (estimate).`, 3);
  }
  lines.sort((a, b) => a.t - b.t || a.order - b.order);
  const shown = lines.slice(0, MAX_LINES);
  const timeline = shown.map((l) => `[${clock(l.t)}] ${l.text}`);
  if (lines.length > shown.length) timeline.push(`(${lines.length - shown.length} more notes after ${clock(shown.at(-1).t)} left out)`);
  return [...head, '', 'Timeline (session time):', ...(timeline.length ? timeline : ['(nothing was recorded)'])].join('\n');
}

/** How long the student waited after each of the patient's turns before speaking (ms). */
function gapsAfterPatient(turns) {
  const out = [];
  for (let i = 1; i < turns.length; i++) {
    const a = turns[i - 1], b = turns[i];
    if (a.role === 'patient' && b.role === 'learner' && num(a.endedAt) && b.startedAt >= a.endedAt) out.push(b.startedAt - a.endedAt);
  }
  return out;
}
function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : 0;
}

/** ANALYSIS_MOCK=1: a fixed answer, for tests (no request). */
export function mockAnalysis(sub, usedVideo = false) {
  const st = sub.evidence?.stats ?? {};
  const task = (sub.evidence?.taskEvidence?.length ?? 0) > 0;
  return {
    summary: `Mock analysis of ${sub.studentName}'s session: ${st.learnerTurns ?? 0} student turns.`,
    criteria: RUBRIC.map((c) => ({
      id: c.id,
      score: c.id === 'time' ? Math.max(0, 8 - (st.interruptions ?? 0)) : 7,
      observed: c.id === 'cueing' || c.id === 'task' ? task : true,
      rationale: `Mock rationale for ${c.label.toLowerCase()}.`,
      moments: [{ at: '00:05', note: 'Mock moment.' }],
    })),
    strengths: ['Mock strength.'],
    improvements: ['Mock thing to work on.'],
    feedbackDraft: 'Mock feedback for the student.',
    caveats: usedVideo ? [] : ['Nonverbal communication judged from automatic camera tracking (mock).'],
  };
}
