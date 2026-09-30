// The rubric a practice session is graded on: six skills of a student clinician talking with a person who has
// aphasia, built on Supported Conversation for Adults with Aphasia (Kagan 1998) and the session's task. The AI
// scores each skill 0-10 from the session (video, transcript, task record, measurements) and the suggested grade
// is their weighted mean, out of 10; a skill the session gave no evidence for is left out and the others count
// for more. The instructor's final grade replaces the suggestion. Used by the server (analysis) and both pages.

export const OUT_OF = 10;

export const RUBRIC = [
  {
    id: 'rapport',
    label: 'Respect and rapport',
    weight: 0.2,
    look: 'A warm, respectful tone; acknowledges the patient’s competence (they know more than they can say); never talks down to them or about them as if they were not there; responds to their frustration or sadness.',
  },
  {
    id: 'clarity',
    label: 'Clear, simple language',
    weight: 0.15,
    look: 'Short sentences, one question at a time, no jargon; checks that the patient understood; repeats or rephrases when they are lost.',
  },
  {
    id: 'time',
    label: 'Giving the patient time',
    weight: 0.2,
    look: 'Waits after a question; does not interrupt, rush or finish the patient’s words for them; keeps a calm, unhurried pace.',
  },
  {
    id: 'cueing',
    label: 'Cueing',
    weight: 0.2,
    look: 'When the patient is stuck, gives cues from least to most help (meaning, then first sound, then the word) instead of the answer straight away, and logs each cue.',
  },
  {
    id: 'task',
    label: 'Task administration',
    weight: 0.1,
    look: 'Explains the task clearly, follows it item by item, and records each outcome accurately.',
  },
  {
    id: 'nonverbal',
    label: 'Nonverbal communication',
    weight: 0.15,
    look: 'Faces the patient and keeps eye contact; open, attentive posture; encouraging nods; gestures that help; a calm, warm face.',
  },
];

export const RUBRIC_IDS = RUBRIC.map((c) => c.id);

/** Round to the nearest half point. */
export const roundHalf = (x) => Math.round(x * 2) / 2;

/**
 * The suggested grade out of OUT_OF from per-skill scores [{ id, score (0-10), observed }]: the weighted mean of
 * the observed skills, rounded to half a point; null when no skill was observed.
 */
export function suggestedScore(criteria = []) {
  let sum = 0;
  let weights = 0;
  for (const c of RUBRIC) {
    const s = criteria.find((x) => x?.id === c.id);
    if (!s || s.observed === false || !Number.isFinite(Number(s.score))) continue;
    sum += c.weight * Math.min(10, Math.max(0, Number(s.score)));
    weights += c.weight;
  }
  return weights ? roundHalf(((sum / weights) * OUT_OF) / 10) : null;
}

/** A grade as the instructor enters it: a number from 0 to OUT_OF in half points, or null if it is not one. */
export function validScore(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > OUT_OF || roundHalf(n) !== n) return null;
  return n;
}
