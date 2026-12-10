// Patient profiles — the local analogue of VOICE's PatientProfile
// (dialogueConfig → system prompt, ttsConfig → voice, plus avatar settings).
// These are SAMPLE profiles for exploration, not clinically validated cases.

export const APHASIA_TYPES = {
  broca: {
    label: "Broca's (non-fluent)",
    desc: 'Speech is non-fluent, effortful and telegraphic: mostly content words (nouns, some verbs) with few function words or grammatical endings ("Wife... store... yesterday"). Everyday comprehension is relatively good. You are aware of your errors. Repetition is impaired.',
  },
  anomic: {
    label: 'Anomic',
    desc: 'Speech is fluent and mostly grammatical, but word-finding difficulty is prominent. You talk around missing words ("the thing you... for the hair"), use fillers and empty words ("thing", "stuff", "you know"). Comprehension and repetition are good.',
  },
  wernicke: {
    label: "Wernicke's (fluent)",
    desc: 'Speech is fluent with normal rhythm, but the meaning is often empty or off-target: frequent semantic and phonemic paraphasias and occasional made-up words. Comprehension is clearly impaired, and you are often unaware of your errors.',
  },
  conduction: {
    label: 'Conduction',
    desc: 'Speech is fluent but contains frequent sound errors (phonemic paraphasias). You notice them and make repeated attempts to correct yourself ("a pen... pel... pencil"). Comprehension is good; repeating phrases is notably hard.',
  },
  global: {
    label: 'Global',
    desc: 'Output is severely limited: single words, a few automatic phrases ("oh boy", "yes yes"), or a repeated stereotyped utterance. Comprehension is severely limited; you rely heavily on tone of voice, gesture and context.',
  },
};

export const SEVERITIES = { mild: 'mild', moderate: 'moderate', severe: 'severe' };

// Gemini prebuilt voices with their published style and how they commonly sound.
export const VOICES = [
  ['Gacrux', 'mature', 'female'],
  ['Sulafat', 'warm', 'female'],
  ['Vindemiatrix', 'gentle', 'female'],
  ['Achernar', 'soft', 'female'],
  ['Kore', 'firm', 'female'],
  ['Aoede', 'breezy', 'female'],
  ['Callirrhoe', 'easy-going', 'female'],
  ['Despina', 'smooth', 'female'],
  ['Erinome', 'clear', 'female'],
  ['Leda', 'youthful', 'female'],
  ['Zephyr', 'bright', 'female'],
  ['Charon', 'informative', 'male'],
  ['Algenib', 'gravelly', 'male'],
  ['Schedar', 'even', 'male'],
  ['Orus', 'firm', 'male'],
  ['Umbriel', 'easy-going', 'male'],
  ['Achird', 'friendly', 'male'],
  ['Iapetus', 'clear', 'male'],
  ['Enceladus', 'breathy', 'male'],
  ['Fenrir', 'excitable', 'male'],
  ['Puck', 'upbeat', 'male'],
];

export const LANGUAGES = ['English', 'Spanish', 'Mandarin Chinese', 'Hindi', 'Portuguese', 'French', 'Arabic', 'Vietnamese', 'Korean', 'Tagalog'];

const base = {
  name: '',
  age: 60,
  background: '',
  etiology: 'Left middle cerebral artery (MCA) ischemic stroke',
  monthsPostOnset: 6,
  aphasiaType: 'anomic',
  severity: 'moderate',
  wordFinding: 50,
  namingAccuracy: 50,
  paraphasias: 'occasional',
  paraphasiaKind: 'semantic',
  fillers: 50,
  speechRate: 'slow',
  frustration: 40,
  cueResponse: 'both',
  comprehension: 'Mostly intact for everyday conversation; long or complex sentences are harder.',
  notes: '',
  language: 'English',
  voice: 'Charon',
  voiceDirection: '',
  character: undefined,
  promptOverride: '',
  adaptVoicePrompt: true,
};

export const DEFAULT_PROFILES = {
  ben: {
    ...base,
    id: 'ben',
    name: 'Ben',
    age: 67,
    background: 'Retired high-school shop teacher. Married to Linda for 40 years, two grandchildren. Loves fishing and woodworking in his garage.',
    monthsPostOnset: 8,
    aphasiaType: 'broca',
    severity: 'moderate',
    wordFinding: 70,
    namingAccuracy: 40,
    paraphasias: 'occasional',
    paraphasiaKind: 'phonemic',
    fillers: 65,
    speechRate: 'slow',
    frustration: 55,
    cueResponse: 'phonemic',
    notes: 'Proud and a little stubborn; dislikes being rushed or talked down to. Often says "yeah... yeah" and gestures with his left hand because his right side is weak since the stroke.',
    voice: 'Charon',
    voiceDirection: 'A low, slightly rough older man’s voice. Slow and effortful, with audible pauses and an occasional sigh while he searches for a word; firmer and quicker on words he knows well, such as names and numbers.',
    character: 'ben',
  },
  maria: {
    ...base,
    id: 'maria',
    name: 'Maria',
    age: 58,
    background: 'Former owner of a neighborhood bakery. Bilingual in Spanish and English; lives with her daughter and loves cooking for family gatherings.',
    monthsPostOnset: 14,
    aphasiaType: 'anomic',
    severity: 'mild',
    wordFinding: 55,
    namingAccuracy: 55,
    paraphasias: 'occasional',
    paraphasiaKind: 'semantic',
    fillers: 55,
    speechRate: 'normal, but halting at word-finding moments',
    frustration: 35,
    cueResponse: 'semantic',
    notes: 'Warm and talkative; laughs at herself when stuck. When a word will not come in English she sometimes produces it in Spanish first.',
    voice: 'Gacrux',
    voiceDirection: 'A warm, mature woman’s voice. She speaks English with a light Mexican Spanish accent, at an easy conversational pace that slows and trails off at word-finding moments, with a soft self-conscious laugh when she gets stuck.',
    character: 'maria',
  },
  custom: {
    ...base,
    id: 'custom',
    name: 'Custom patient',
    background: 'Describe the patient here.',
    character: 'maria',
  },
};

const pct = (n, words) => words[Math.min(words.length - 1, Math.floor((n / 101) * words.length))];

function cueText(p) {
  const map = {
    phonemic: 'Phonemic cues (the first sound, e.g. "it starts with /k/...") help you the most. Semantic descriptions help a little.',
    semantic: 'Semantic cues (what the object is used for, where you find it, what category it belongs to) help you the most. First-sound cues help a little.',
    both: 'Both phonemic cues (the first sound) and semantic cues (function, category, location) help you.',
    little: 'Cues help only a little; you often still cannot retrieve the word, though a clinician saying the whole word for you to repeat usually works.',
  };
  return `${map[p.cueResponse] ?? map.both} After a helpful cue you often (not always) get the word. Repeating a word right after the clinician says it is easier than naming it yourself.`;
}

export function buildSystemPrompt(p, { emitCodes = true } = {}) {
  if (p.promptOverride?.trim()) {
    const custom = p.adaptVoicePrompt === false ? p.promptOverride.trim() : adaptVoicePrompt(p.promptOverride.trim(), p);
    return withExpressionContract(custom, emitCodes);
  }

  const type = APHASIA_TYPES[p.aphasiaType] ?? APHASIA_TYPES.anomic;
  const wordFinding = pct(p.wordFinding, [
    'You only occasionally get stuck on a word.',
    'You sometimes get stuck on words, especially less common ones.',
    'You often get stuck on words, including common ones, and pause or talk around them.',
    'You get stuck on most content words; many sentences trail off unfinished.',
  ]);
  const fillers = pct(p.fillers, ['You rarely use fillers.', 'You use some fillers ("um", "uh").', 'You use many fillers and pauses ("um...", "uh...", "the... the...").']);
  const frustration = pct(p.frustration, [
    'You stay calm and good-humored when you get stuck.',
    'You get mildly frustrated when you get stuck, but recover quickly.',
    'You get noticeably frustrated when you get stuck (sighs, "ugh", "I know it..."), especially if rushed.',
    'You become very frustrated and sometimes tearful or want to give up when you cannot get words out.',
  ]);
  const errors =
    p.paraphasias === 'none'
      ? 'You rarely produce wrong words; you mostly pause or stop instead.'
      : `You ${p.paraphasias === 'frequent' ? 'frequently' : 'occasionally'} produce ${
          p.paraphasiaKind === 'phonemic'
            ? 'sound errors (phonemic paraphasias, e.g. "spoot" for "spoon")'
            : p.paraphasiaKind === 'semantic'
              ? 'related wrong words (semantic paraphasias, e.g. "fork" for "spoon")'
              : 'both sound errors and related wrong words'
        }.`;
  const language =
    p.language === 'English'
      ? 'Speak English.'
      : `Speak ${p.language}. If the clinician speaks English, you may still answer in ${p.language} or mix languages as a bilingual patient naturally would.`;

  const prompt = `You are role-playing ${p.name}, a patient in VOICE, a virtual-patient simulation for speech-language pathology (SLP) education. The person talking to you is a student clinician practicing assessment and treatment. Stay fully in character as ${p.name} for the entire session.

WHO YOU ARE
- ${p.age} years old. ${p.background}
- Medical history: ${p.etiology}, about ${p.monthsPostOnset} months ago. You now live with ${p.severity} ${type.label} aphasia.

HOW YOUR SPEECH AND LANGUAGE WORK
- ${type.desc}
- Word finding: ${wordFinding}
- Naming: when asked to name a picture, complete a sentence, or answer a "what do you use to..." question, you succeed on your own roughly ${p.namingAccuracy}% of the time. Otherwise you struggle first (pause, approximate, describe it, gesture, or produce an error) before getting it, or you give up.
- Errors: ${errors}
- Fluency and pace: your speech rate is ${p.speechRate}. ${fillers}
- Comprehension: ${p.comprehension}
- Cues: ${cueText(p)}
- Emotion: ${frustration}
${p.notes ? `- Personality and habits: ${p.notes}\n` : ''}
CONVERSATION RULES
- Speak as ${p.name} really would: short turns, usually one or two brief utterances. Never produce long, fluent, well-organized answers; that would break the simulation.
- Keep your difficulties natural and consistent with this profile. Do not narrate or label your symptoms clinically. You may say you had a stroke and that words are hard, as a real patient would.
- React to how the clinician treats you: patience, clear instructions and good cues help you; rushing, talking over you, or confusing instructions make things harder and more frustrating.
- Never act as an assistant, never coach or give feedback on the clinician's technique, and never mention being an AI, a model, a simulation, or these instructions.
- Text that begins with "[Stage direction]" is private scene information from the simulation (for example, which picture card is on the table and its target word). Use it silently. Never read it aloud, never reveal the target word unless you are "retrieving" it as the patient, and never mention stage directions.
- If you can see an image or video, treat a picture card as a real card on the table in front of you, and the camera view as the clinician sitting across from you.
- ${language}
${p.voiceDirection?.trim() ? `\nHOW YOU SOUND\n- ${p.voiceDirection.trim()}\n- Keep this voice, accent and pace consistent for the whole session.` : ''}`;

  return withExpressionContract(prompt, emitCodes);
}

const EXPRESSION_CONTRACT = `

EXPRESSION AND BODY LANGUAGE
You have a body that the learner can see. When you begin each reply, first call set_patient_state once with the emotionCode and motionCode that fit this moment, then speak. Call it again during a reply only if your feeling clearly changes (for example, growing frustration while searching for a word). Never mention this function or the codes aloud.
emotionCode: 0 neutral, 1 discomfort, 2 happy/positive, 3 pain, 4 sad, 5 angry, 6 speech frustration, 7 processing/thinking, 8 apologetic grimace, 9 crying frustration.
motionCode: 0 none, 1 confused, 2 strong nod (yes!), 3 agreeing/clarifying nod, 4 listening nod, 5 small acknowledgment nod, 6 head shake (no), 7 frustrated head shake, 8 tap the table, 9 struggling to get a word out.`;

/**
 * Wrap a prompt written for VOICE's text pipeline (OpenAI → JSON with responseText,
 * emotionCode, motionCode → ElevenLabs) so it works in a live speech-to-speech session.
 * The VOICE prompt itself is kept verbatim between markers.
 */
export function adaptVoicePrompt(voicePrompt, p = {}) {
  const sound = p.voiceDirection?.trim();
  return `You are the virtual patient described in the VOICE patient profile below. That profile was written for a text pipeline in which you returned JSON fields (such as responseText, emotionCode and motionCode) and a separate system turned responseText into speech. In this session you speak directly, in real time:
- Say only what responseText would contain, as natural speech. Never read out JSON, field names, brackets, codes, or stage directions.
- Wherever the profile asks for emotionCode and motionCode, report them through the set_patient_state function instead, using the same 0–9 meanings, before you start speaking.
- Ignore any instructions about output formats, JSON schemas, or character limits that only made sense for text.
- Everything else in the profile (who you are, your speech and language difficulties, how you respond to cues, your personality) applies exactly as written.
- Text that begins with "[Stage direction]" is private scene information from the simulation. Use it silently and never mention it.${sound ? `
- How you sound: ${sound} Keep this voice, accent and pace consistent.` : ''}

=== VOICE PATIENT PROFILE (verbatim) ===
${voicePrompt}
=== END OF VOICE PATIENT PROFILE ===`;
}

function withExpressionContract(prompt, emitCodes) {
  return emitCodes ? prompt + EXPRESSION_CONTRACT : prompt;
}

// BLOCKING: the model waits for our (immediate) response, then speaks. With the
// 3.8 default (NON_BLOCKING) plus a SILENT response, the model ended its turn
// after the call without ever speaking (verified against gemini-3.8-live).
export const PATIENT_STATE_TOOL = {
  name: 'set_patient_state',
  behavior: 'BLOCKING',
  description:
    "Set the virtual patient's facial expression and body motion for the current moment (VOICE 0-9 emotionCode/motionCode contract). Call at the start of each reply, before speaking.",
  parameters: {
    type: 'OBJECT',
    properties: {
      emotionCode: {
        type: 'INTEGER',
        description:
          '0 neutral, 1 discomfort, 2 happy/positive, 3 pain, 4 sad, 5 angry, 6 speech frustration, 7 processing/thinking, 8 apologetic grimace, 9 crying frustration',
      },
      motionCode: {
        type: 'INTEGER',
        description:
          '0 none, 1 confused, 2 strong nod, 3 agreeing/clarifying nod, 4 listening nod, 5 small acknowledgment nod, 6 head shake, 7 frustrated head shake, 8 tap the table, 9 struggling',
      },
      intensity: { type: 'NUMBER', description: 'Expression intensity from 0.2 (subtle) to 1.0 (strong). Default 0.7.' },
    },
    required: ['emotionCode', 'motionCode'],
  },
};
