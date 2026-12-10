// The patient's comfort: one score for how the student kept the patient at ease, from everything the session
// measured, with the reasons and the moments behind it. A training aid built on Supported Conversation for Adults
// with Aphasia (Kagan): speak to the patient as a capable adult, give them time, use clear words and a warm,
// attentive manner. It is not a validated clinical measure, and the weights are a first version for the SLP
// faculty to set.
//
// Parts (each 0-100, about 70 = fine, 90+ = warm and patient):
//   words      what the student said, turn by turn (Gemini judges each one: server.js /api/comfort/turn)
//   face       a warm, relaxed face against a tense one (the facial-expression estimate, face-emotion.js),
//              tension counting more while the patient is speaking
//   attention  facing the patient, nodding, leaning in; touching the face (movement.js)
//   patience   not speaking over the patient, not speaking too fast
//   patient    how the patient reacted (her emotion codes)

export const COMFORT_SIGNALS = {
  good: ['empathy', 'encouragement', 'gives_time', 'acknowledges_competence', 'helpful_cue', 'clear_and_simple', 'checks_understanding', 'respectful_tone'],
  bad: ['rushing', 'impatient', 'speaks_for_her', 'blunt_correction', 'condescending', 'dismissive', 'too_complex', 'jargon', 'talks_about_her'],
};

export const SIGNAL_LABELS = {
  empathy: 'empathy',
  encouragement: 'encouragement',
  gives_time: 'gives time',
  acknowledges_competence: 'treats her as capable',
  helpful_cue: 'helpful cue',
  clear_and_simple: 'clear and simple',
  checks_understanding: 'checks understanding',
  respectful_tone: 'respectful tone',
  rushing: 'rushing',
  impatient: 'impatient',
  speaks_for_her: 'speaks for her',
  blunt_correction: 'blunt correction',
  condescending: 'talks down',
  dismissive: 'dismissive',
  too_complex: 'too complex',
  jargon: 'jargon',
  talks_about_her: 'talks about her',
};

/** A live tip for a turn that may have made the patient uncomfortable (its strongest signal), if Gemini gave no better wording. */
export const SIGNAL_TIPS = {
  rushing: 'Give her time: try “Take your time.”',
  impatient: 'Give her time: try “Take your time, I’m listening.”',
  speaks_for_her: 'Let her try first, then help with a cue.',
  blunt_correction: 'Correct gently: “Not quite. It’s something you…”',
  condescending: 'Speak to her as an adult: specific, natural praise works best.',
  dismissive: 'Acknowledge how she feels before moving on.',
  too_complex: 'One short question at a time helps her.',
  jargon: 'Use everyday words instead of clinical terms.',
  talks_about_her: 'Talk to her, not about her.',
};

export const COMFORT_WEIGHTS = { words: 0.35, face: 0.2, attention: 0.15, patience: 0.15, patient: 0.15 };

export const COMFORT_BANDS = [
  [80, 'Warm and patient'],
  [65, 'Comfortable'],
  [45, 'Some uncomfortable moments'],
  [0, 'Uncomfortable for the patient'],
];

export const TENSE_EXPRESSIONS = ['angry', 'disgusted', 'fearful', 'sad'];

/** The patient's emotion codes (VOICE 0-9), as a reaction: +1 relaxed, -1 distressed; frustration with her own speech counts a little. */
const PATIENT_REACTION = { 2: 1, 1: -1, 5: -1, 9: -1, 6: -0.3, 8: -0.3 };

const clamp = (x) => Math.max(0, Math.min(100, Math.round(x)));
const overlap = (a0, a1, spans) => spans.reduce((s, [b0, b1]) => s + Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)), 0);

export function bandOf(score) {
  return COMFORT_BANDS.find(([min]) => score >= min)[1];
}

/**
 * The session's score. All times in seconds from the session's start.
 *   turns: the student's turns [{ t, text, impact (-2..2), signals, why, better, pace (syl/s) }] (impact absent: not judged)
 *   expression: { seconds: { neutral, happy, … }, segments: [{ emotion, start, end }] } or null
 *   movement: { seconds: { tracked, facing, away, down, unseen, in, back }, counts: { nod, … }, segments: [{ track, kind, start, end }] } or null
 *   interruptions: [t, …] the student spoke over the patient
 *   patientCodes: [{ t, emotionCode }]
 *   patientSpeaking: [[start, end], …]
 *   paceThreshold: syllables per second counted as too fast
 * Returns { score, band, parts: { words, face, attention, patience, patient } (each { score, basis } or null), moments }.
 */
export function comfortScore({ turns = [], expression = null, movement = null, interruptions = [], patientCodes = [], patientSpeaking = [], paceThreshold = 4.6, durationS = null } = {}, { weights = COMFORT_WEIGHTS } = {}) {
  const parts = { words: null, face: null, attention: null, patience: null, patient: null };
  const moments = [];
  const minutes = Math.max(0.5, (durationS ?? Math.max(1, ...turns.map((x) => x.t ?? 0), ...patientSpeaking.map(([, b]) => b))) / 60);

  // ---- words ----
  const judged = turns.filter((x) => Number.isFinite(x.impact));
  if (judged.length) {
    const mean = judged.reduce((s, x) => s + x.impact, 0) / judged.length;
    const harsh = judged.filter((x) => x.impact <= -2).length;
    const good = judged.filter((x) => x.impact > 0).length;
    const bad = judged.filter((x) => x.impact < 0).length;
    parts.words = { score: clamp(70 + 15 * mean - 5 * harsh), basis: `${judged.length} turn${judged.length > 1 ? 's' : ''}: ${good} comforting, ${judged.length - good - bad} neutral, ${bad} uncomfortable` };
    for (const x of judged) {
      const quote = `“${trimQuote(x.text)}”`;
      if (x.impact < 0) moments.push({ t: x.t, kind: 'improve', weight: -x.impact * 2, text: `${quote}: ${x.why || x.signals.map((s) => SIGNAL_LABELS[s] ?? s).join(', ')}${x.better ? `. Try: “${x.better}”` : ''}` });
      else if (x.impact >= 2) moments.push({ t: x.t, kind: 'good', weight: 2, text: `${quote}: ${x.why || 'comforting'}` });
    }
  }

  // ---- face ----
  const exSeconds = expression?.seconds;
  const tracked = exSeconds ? Object.values(exSeconds).reduce((s, v) => s + v, 0) : 0;
  if (tracked >= 10) {
    const warm = (exSeconds.happy ?? 0) / tracked;
    const tenseSegs = (expression.segments ?? []).filter((x) => TENSE_EXPRESSIONS.includes(x.emotion));
    const tense = tenseSegs.reduce((s, x) => s + (x.end - x.start), 0) / tracked;
    // tension while the patient speaks or struggles counts double: that is when she looks at the student's face
    const heard = patientSpeaking.reduce((s, [a, b]) => s + (b - a), 0);
    const tenseHeard = heard > 0 ? tenseSegs.reduce((s, x) => s + overlap(x.start, x.end, patientSpeaking), 0) / heard : 0;
    const t2 = Math.max(tense, Math.min(1, 2 * tenseHeard));
    parts.face = { score: clamp(70 + 30 * warm - 150 * t2), basis: `warm ${Math.round(warm * 100)}% of the time, tense ${Math.round(tense * 100)}%${heard > 0 ? ` (${Math.round(tenseHeard * 100)}% while she spoke)` : ''}` };
    for (const x of tenseSegs) {
      const d = x.end - x.start;
      const during = overlap(x.start, x.end, patientSpeaking);
      if (d >= 2) moments.push({ t: x.start, kind: 'improve', weight: d + during, text: `Your face looked tense for ${Math.round(d)} s${during > 0.5 ? ' while she was speaking' : ''}` });
    }
  }

  // ---- attention ----
  const mv = movement?.seconds;
  if (mv?.tracked >= 10) {
    const facing = mv.facing / mv.tracked;
    const counts = movement.counts ?? {};
    const nods = (counts.nod ?? 0) / minutes;
    const lean = (mv.in ?? 0) / mv.tracked;
    parts.attention = { score: clamp(100 * facing + Math.min(10, 3 * nods) + 10 * lean - 4 * (counts.touch ?? 0)), basis: `facing her ${Math.round(facing * 100)}% of the time, ${counts.nod ?? 0} nod${counts.nod === 1 ? '' : 's'}, leaning in ${Math.round(lean * 100)}%${counts.touch ? `, touched your face ${counts.touch}×` : ''}` };
    for (const x of movement.segments ?? []) {
      if (x.track !== 'posture' || !['away', 'down', 'unseen'].includes(x.kind)) continue;
      const during = overlap(x.start, x.end, patientSpeaking);
      if (during >= 4) moments.push({ t: x.start, kind: 'improve', weight: during / 2, text: `${x.kind === 'down' ? 'Looked down' : x.kind === 'unseen' ? 'Out of view' : 'Looked away'} for ${Math.round(during)} s while she was speaking` });
    }
    if ((counts.nod ?? 0) >= 2) moments.push({ t: (movement.events ?? []).find((e) => e.kind === 'nod')?.t ?? 0, kind: 'good', weight: 1, text: `Nodded ${counts.nod} times: it shows her you are listening` });
  }

  // ---- patience ----
  const withPace = turns.filter((x) => Number.isFinite(x.pace));
  const fast = withPace.filter((x) => x.pace > paceThreshold).length;
  if (judged.length || withPace.length || interruptions.length) {
    const fastShare = withPace.length ? fast / withPace.length : 0;
    parts.patience = { score: clamp(100 - 12 * interruptions.length - 30 * fastShare), basis: `spoke over her ${interruptions.length}×, ${fast} of ${withPace.length} turns spoken fast` };
    for (const t of interruptions) moments.push({ t, kind: 'improve', weight: 3, text: 'Spoke over her before she had finished' });
  }

  // ---- the patient's reaction ----
  const codes = patientCodes.filter((x) => Number.isFinite(x.emotionCode));
  if (codes.length >= 2) {
    const r = codes.reduce((s, x) => s + (PATIENT_REACTION[x.emotionCode] ?? 0), 0) / codes.length;
    const relaxed = codes.filter((x) => x.emotionCode === 2).length;
    const distressed = codes.filter((x) => [1, 5, 9].includes(x.emotionCode)).length;
    parts.patient = { score: clamp(70 + 30 * r), basis: `of her ${codes.length} reactions: ${relaxed} relaxed, ${distressed} distressed` };
    const tearful = codes.find((x) => x.emotionCode === 9);
    if (tearful) moments.push({ t: tearful.t, kind: 'improve', weight: 3, text: 'She became tearful with frustration' });
  }

  const used = Object.entries(parts).filter(([, p]) => p);
  const wsum = used.reduce((s, [k]) => s + (weights[k] ?? 0), 0);
  const score = used.length && wsum > 0 ? clamp(used.reduce((s, [k, p]) => s + (weights[k] ?? 0) * p.score, 0) / wsum) : null;
  // the moments to show: the biggest things to work on first, then what went well, in time order within each
  const improve = moments.filter((m) => m.kind === 'improve').sort((a, b) => b.weight - a.weight).slice(0, 6);
  const good = moments.filter((m) => m.kind === 'good').sort((a, b) => b.weight - a.weight).slice(0, 4);
  return {
    score,
    band: score == null ? null : bandOf(score),
    parts,
    weights,
    moments: [...improve.sort((a, b) => a.t - b.t), ...good.sort((a, b) => a.t - b.t)].map(({ weight, ...m }) => ({ ...m, t: Math.round(m.t * 10) / 10 })),
  };
}

function trimQuote(s) {
  const t = String(s ?? '').trim().replace(/\s+/g, ' ');
  return t.length > 80 ? `${t.slice(0, 77)}…` : t;
}

/** The live tip for a judged turn, or null: a warmer wording for an uncomfortable one, praise for a clearly comforting one. */
export function turnTip(j) {
  if (!j || !Number.isFinite(j.impact)) return null;
  if (j.impact < 0) {
    const sig = j.signals?.find((s) => SIGNAL_TIPS[s]);
    return { tone: 'tip', text: j.better ? `Kinder: “${j.better}”` : SIGNAL_TIPS[sig] ?? 'Keep it calm and patient: she needs time.' };
  }
  if (j.impact >= 2) return { tone: 'good', text: 'That was encouraging: it helps her keep trying.' };
  return null;
}
