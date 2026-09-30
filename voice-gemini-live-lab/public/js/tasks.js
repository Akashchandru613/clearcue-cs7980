// Task sections modeled on VOICE's Phase 1 sections (A Object Naming,
// B Word Fluency, C Sentence Completion, D Responsive Speech) plus a free
// case-history conversation. Items here are local samples.

export const TASKS = [
  {
    id: 'conversation',
    section: '—',
    label: 'Case-history conversation',
    kind: 'conversation',
    instructions: 'Open-ended interview: introduce yourself, build rapport, and ask about the stroke, daily life, and communication goals.',
    direction: 'The clinician is starting an open-ended case-history conversation with you. Respond naturally as yourself.',
    items: [],
  },
  {
    id: 'naming',
    section: 'A',
    label: 'Object naming',
    kind: 'naming',
    instructions: 'Show a picture card, ask the patient to name it, cue as needed, then record the outcome.',
    direction:
      'The clinician is starting an object-naming task. They will show you picture cards one at a time and ask you to name each object. Show your typical word-finding pattern.',
    items: [
      // the shared VOICE script (Task 1, the same item on both platforms): its cues are the script's own wording
      { id: 'shirt', target: 'shirt', emoji: '👕', semantic: 'It is what you wear on your upper body.', phonemicCue: 'It starts with “Sh” like “shoe”.', modelCue: 'Say “shirt”.', shared: true },
      { id: 'key', target: 'key', emoji: '🔑', semantic: 'You use it to open a door', phonemic: '/k/' },
      { id: 'cup', target: 'cup', emoji: '☕', semantic: 'You drink coffee from it', phonemic: '/k/' },
      { id: 'scissors', target: 'scissors', emoji: '✂️', semantic: 'You cut paper with them', phonemic: '/s/' },
      { id: 'apple', target: 'apple', emoji: '🍎', semantic: 'A red fruit', phonemic: '/æ/' },
      { id: 'toothbrush', target: 'toothbrush', emoji: '🪥', semantic: 'You clean your teeth with it', phonemic: '/t/' },
      { id: 'umbrella', target: 'umbrella', emoji: '☂️', semantic: 'Keeps you dry in the rain', phonemic: '/ʌ/' },
      { id: 'hammer', target: 'hammer', emoji: '🔨', semantic: 'You hit nails with it', phonemic: '/h/' },
      { id: 'banana', target: 'banana', emoji: '🍌', semantic: 'A long yellow fruit', phonemic: '/b/' },
      { id: 'watch', target: 'watch', emoji: '⌚', semantic: 'Tells the time on your wrist', phonemic: '/w/' },
      { id: 'telephone', target: 'telephone', emoji: '☎️', semantic: 'You call people with it', phonemic: '/t/' },
    ],
  },
  {
    id: 'fluency',
    section: 'B',
    label: 'Word fluency',
    kind: 'fluency',
    instructions: 'Give the category, start the 60-second timer, and let the patient list as many words as they can. Enter the count at the end.',
    direction: 'The clinician is starting a word-fluency task: you will be asked to name as many things in a category as you can in one minute.',
    items: [
      { id: 'animals', target: 'animals', prompt: 'Name as many animals as you can in one minute.', seconds: 60 },
      { id: 'foods', target: 'foods', prompt: 'Name as many foods as you can in one minute.', seconds: 60 },
      { id: 'clothing', target: 'clothing', prompt: 'Name as many pieces of clothing as you can in one minute.', seconds: 60 },
    ],
  },
  {
    id: 'completion',
    section: 'C',
    label: 'Sentence completion',
    kind: 'completion',
    instructions: 'Read the sentence stem aloud and let the patient supply the final word.',
    direction: 'The clinician is starting a sentence-completion task. They will say the beginning of a sentence and you should say the missing last word.',
    items: [
      // the shared VOICE script (Task 2, the same sentence on both platforms) and its cues
      { id: 'umbrella', stem: 'When it rains, you use an…', target: 'umbrella', semantic: 'It keeps you dry in the rain. You hold it above your head.', phonemicCue: 'It starts with “um…”.', modelCue: 'Say “umbrella”.', shared: true },
      { id: 'toothbrush', stem: 'You brush your teeth with a…', target: 'toothbrush' },
      { id: 'bed', stem: 'At night, you sleep in a…', target: 'bed' },
      { id: 'cup', stem: 'You drink your coffee from a…', target: 'cup' },
      { id: 'key', stem: 'To open the locked door, you need a…', target: 'key' },
      { id: 'pepper', stem: 'Pass the salt and…', target: 'pepper' },
      { id: 'mail', stem: 'Every day the mail carrier brings the…', target: 'mail' },
      { id: 'butter', stem: 'Bread and…', target: 'butter' },
    ],
  },
  {
    id: 'responsive',
    section: 'D',
    label: 'Responsive speech',
    kind: 'responsive',
    instructions: 'Ask the question and let the patient answer with a single word.',
    direction: 'The clinician is starting a responsive-speech task. They will ask short questions that each have a one-word answer.',
    items: [
      { id: 'scissors', prompt: 'What do you use to cut paper?', target: 'scissors' },
      { id: 'cow', prompt: 'What animal gives us milk?', target: 'cow' },
      { id: 'clock', prompt: 'What do you look at to tell the time?', target: 'clock (or watch)' },
      { id: 'stove', prompt: 'Where do you cook soup?', target: 'stove' },
      { id: 'snow', prompt: 'What is white and falls from the sky in winter?', target: 'snow' },
      { id: 'soap', prompt: 'What do you wash your hands with?', target: 'soap' },
    ],
  },
];

export const CUES = [
  { id: 'semantic', label: 'Semantic' },
  { id: 'phonemic', label: 'Phonemic' },
  { id: 'sentence', label: 'Sentence completion' },
  { id: 'gestural', label: 'Gestural' },
  { id: 'written', label: 'Written' },
  { id: 'repetition', label: 'Repetition model' },
  { id: 'wait', label: 'Extra wait time' },
];

export const OUTCOMES = [
  { id: 'correct', label: 'Correct (independent)' },
  { id: 'correct_cued', label: 'Correct after cue' },
  { id: 'error', label: 'Error / paraphasia' },
  { id: 'no_response', label: 'No response' },
];

/**
 * The cues for an item, in the order the Hint button reveals them, one per click: meaning (semantic) →
 * first sound (phonemic) → model (say it after me). Items from the shared VOICE scripts carry their own
 * wording; others get it built from their target. type is the CUES id the cue is logged under.
 */
export function itemCues(item) {
  if (!item?.target) return [];
  const word = String(item.target).split(/\s+\(/)[0].trim();
  const sentence = (s) => (/[.!?…”]$/.test(s) ? s : `${s}.`);
  const first = word.toLowerCase().startsWith('sh') || word.toLowerCase().startsWith('ch') || word.toLowerCase().startsWith('th') ? word.slice(0, 2) : word.slice(0, 1);
  return [
    item.semantic ? { type: 'semantic', label: 'Meaning', text: sentence(item.semantic) } : null,
    { type: 'phonemic', label: 'First sound', text: item.phonemicCue ?? (item.phonemic ? `It starts with ${item.phonemic}…` : `It starts with “${first}…”.`) },
    { type: 'repetition', label: 'Model', text: item.modelCue ?? `Say “${word}”.` },
  ].filter(Boolean);
}

export function itemDirection(task, item) {
  switch (task.kind) {
    case 'naming':
      return `[Stage direction] The clinician now places a picture card on the table showing: ${item.target}. The target word is "${item.target}". Wait for the clinician's question, then try to name it according to your profile.`;
    case 'completion':
      return `[Stage direction] Next sentence-completion item. The clinician will say: "${item.stem}" The target word is "${item.target}".`;
    case 'responsive':
      return `[Stage direction] Next responsive-speech question: "${item.prompt}" The expected answer is "${item.target}".`;
    case 'fluency':
      return `[Stage direction] Word-fluency category: ${item.target}. You have about ${item.seconds} seconds. Produce category members at a rate and with pauses and errors that fit your profile; slow down over time.`;
    default:
      return '';
  }
}

/**
 * The naming item on the picture card standing on her table (Vidu): she leans forward and looks at it, then names
 * it. First this (silent context, as the look starts), then cardNameDirection once she has looked (that one asks
 * for her reply).
 */
export function cardItemDirection(item, { again = false } = {}) {
  const what = again
    ? `The clinician asks you to look at the picture card again. It shows: ${item.target}.`
    : `The clinician puts a new picture on the picture card standing on the table in front of you. It shows: ${item.target}.`;
  return `[Stage direction] ${what} The target word is "${item.target}". You now lean forward a little and look at the picture closely for a few seconds: this happens by itself, so do not call handle_object for the card, and do not speak yet. You will be told when you have looked at it.`;
}

export function cardNameDirection(item) {
  return `[Stage direction] You have looked at the picture on the card. Now try to name the picture (${item.target}), the way your profile says you name things: with effort, groping for the first sound, maybe a wrong or partial word. Do not mention the card or this direction.`;
}

/** Render a picture card (emoji on a white card) to a JPEG for the model's video input. */
export function renderCardJpeg(item, size = 768) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#8b6b4a';
  ctx.fillRect(0, 0, size, size);
  const pad = size * 0.09;
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 24;
  ctx.beginPath();
  ctx.roundRect(pad, pad, size - pad * 2, size - pad * 2, 28);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.font = `${Math.round(size * 0.5)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(item.emoji, size / 2, size / 2 + size * 0.02);
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
}
