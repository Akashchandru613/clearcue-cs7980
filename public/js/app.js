import { ACCESS_KEY, ADMIN_KEY, STUDENT_TOKEN, withKey, keepKeys } from './access.js'; // first: every request after this carries a hosted copy's key
import { LocalAvatar, DEFAULT_TUNING, DEFAULT_EMOTION_PRESETS, EMOTIONS, MOTIONS, FACE_PARAMS, HAIR_STYLES } from './avatar.js';
import { MicStreamer, PcmPlayer, base64ToBytes, bytesToBase64, DroneDetector, HissTrimmer, SilenceDetector, transcriptRecall, pcmToWav, MIN_VOICE_TEMPERATURE, MAX_VOICE_TEMPERATURE, voiceTemperature } from './audio-io.js';
import { AvatarVideoPlayer, sniffMp4 } from './video-player.js';
import { LiveSession } from './live-session.js';
import { DEFAULT_PROFILES, APHASIA_TYPES, SEVERITIES, VOICES, LANGUAGES, buildSystemPrompt, PATIENT_STATE_TOOL, objectTool, OBJECT_ACTIONS, findObject, objectHandling } from './profiles.js';
import { TASKS, CUES, OUTCOMES, itemDirection, itemCues, renderCardJpeg, cardItemDirection, cardNameDirection } from './tasks.js';
import { TableCard, cardFace } from './table-card.js';
import { EvidenceRecorder, fmt } from './evidence.js';
import { Avatar3D, DEFAULT_TUNING_3D, DEFAULT_EXPRESSIONS_3D, CHARACTERS, ARKIT } from './avatar3d.js';
import { characterOptions, loadCharacter, preparePhoto, saveCustomCharacter, deleteCustomCharacter } from './characters.js';
import { LipSyncTimeline } from './lipsync.js';
import { blobStore } from './store.js';
import { HandTremor } from './hand-tremor.js';
import { SessionRecorder } from './session-recorder.js';
import { PaceCoach } from './speech-rate.js';
import { FaceCoach, FACE_RULES } from './face-coach.js';
import { EmotionEstimator, EMOTIONS as EXPRESSIONS, EMOTION_KEYS as EXPRESSION_KEYS } from './face-emotion.js';
import { MovementTracker, MOVEMENTS, POSTURES } from './movement.js';

// ===========================================================================
// State (persisted per browser — a convenience, not evidence storage)

const STORE_KEY = 'voice-live-lab:v1';
const LIVE_MODELS = ['gemini-3.8-live', 'gemini-3.8-live-extended-thinking'];
const VOICE_THRESHOLD = 0.018;

const DEFAULT_SESSION = {
  // record the student (camera + both voices) from Start session to End session (session-recorder.js)
  record: true,
  // real-time feedback for the student: speaking pace from the mic, one facial movement from the camera
  coach: { pace: true, paceThreshold: 4.6, face: true, faceKind: 'smile', expression: true, expressionLive: true, movement: true, movementLive: true },
  backend: 'gemini',
  model: 'gemini-3.8-live',
  avatarMode: '3d',
  avatarSource: 'preset',
  avatarName: 'Ben',
  vadMode: 'auto',
  startSensitivity: 'START_SENSITIVITY_UNSPECIFIED',
  endSensitivity: 'END_SENSITIVITY_UNSPECIFIED',
  prefixPaddingMs: 0,
  silenceDurationMs: 0,
  bargeIn: true,
  speakerSafe: true,
  heygen: { quality: 'high', sandbox: false, zoom: 1, offsetY: 0, checkSpeech: true },
  // sendStudentWords / matchActions off by default: raw words as motion prompts made Vidu invent actions (a pen turned into a cup)
  // objectMode 'motion': she moves the real object herself (the bench's best: 3/3 real pick-ups); 'reference', the
  // old object picture, made Vidu draw an extra copy of it instead (3/3). tremor: drawn by the page (hand-tremor.js)
  vidu: { model: 'vidu-s2', startDelayMs: 1000, sendStudentWords: false, sendCodes: true, matchActions: false, objectMode: 'motion', objectModeChecked: true, stagedMotion: false, tremor: true, tremorStrength: 1.5, tremorSized: true, tiredVoice: 1.5, zoom: 1, offsetY: 0 },
  camera: false,
  emitCodes: true,
  temperatureOverride: false,
  temperature: 1,
  framing: { fit: 'cover', zoom: 1, offsetY: 0 },
  stageShape: 'portrait', // 'portrait' (5:6) or 'wide' (16:9)
};

function deepMerge(base, extra) {
  if (!base || typeof base !== 'object' || Array.isArray(base)) return extra ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(extra ?? {})) {
    out[k] = base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

const startupNotices = []; // settings loadState had to repair, shown once the page is up

function loadState() {
  const defaults = {
    profiles: structuredClone(DEFAULT_PROFILES),
    profileId: 'ben',
    tuning: structuredClone(DEFAULT_TUNING),
    tuning3d: structuredClone(DEFAULT_TUNING_3D),
    customCharacters: [],
    session: structuredClone(DEFAULT_SESSION),
    taskId: 'conversation',
    tab: 'patient',
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!saved) return defaults;
    const merged = deepMerge(defaults, saved);
    // Expression presets are replaced whole, so shapes a user removed stay removed.
    for (const [code, preset] of Object.entries(saved.tuning?.emotions ?? {})) merged.tuning.emotions[code] = preset;
    for (const [family, presets] of Object.entries(saved.tuning3d?.emotions ?? {})) {
      for (const [code, preset] of Object.entries(presets ?? {})) merged.tuning3d.emotions[family][code] = preset;
    }
    if (Array.isArray(saved.customCharacters)) merged.customCharacters = saved.customCharacters;
    // Browsers that saved settings before the clinic scene existed still get it
    if (!saved.tuning3d?.scene) Object.assign(merged.tuning3d, { scene: DEFAULT_TUNING_3D.scene, framing: DEFAULT_TUNING_3D.framing });
    // A built-in profile that was rewritten (higher version) replaces the saved copy
    for (const [id, profile] of Object.entries(DEFAULT_PROFILES)) {
      if ((saved.profiles?.[id]?.version ?? 1) < (profile.version ?? 1)) merged.profiles[id] = structuredClone(profile);
    }
    // The old default object mode (a picture of the object) made Vidu draw an extra copy of it rather than pick it up
    const v = merged.session.vidu;
    if (!saved.session?.vidu?.objectModeChecked && v.objectMode !== 'motion') {
      if (v.objectMode === 'reference') startupNotices.push('Vidu objects: the patient now picks up the real object herself, slowly, with her left hand. The old setting, giving Vidu a picture of the object, made Vidu draw an extra copy of it (a second, oversized cup) instead of a pick-up. You can still choose it in the Avatar tab.');
      v.objectMode = 'motion';
    }
    v.objectModeChecked = true;
    // The tremor's old default size (1×) was too faint to notice on the stage (30 Nov): a saved 1× moves up once
    if (!saved.session?.vidu?.tremorSized && (v.tremorStrength ?? 1) === 1) v.tremorStrength = DEFAULT_SESSION.vidu.tremorStrength;
    v.tremorSized = true;
    // A saved temperature outside the safe range breaks Gemini's voice (see voiceTemperature); back to the default
    if (merged.session.temperatureOverride && voiceTemperature(merged.session.temperature) !== merged.session.temperature) {
      startupNotices.push(`Your saved temperature (${merged.session.temperature}) was switched off: below ${MIN_VOICE_TEMPERATURE.toFixed(1)}, Gemini's voice turns into a steady “aaah” or goes silent while the transcript continues, and above ${MAX_VOICE_TEMPERATURE.toFixed(1)} its words garble. The patient now uses the model's default temperature.`);
      merged.session.temperatureOverride = false;
      merged.session.temperature = DEFAULT_SESSION.temperature;
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(merged));
      } catch {}
    }
    return merged;
  } catch {
    return defaults;
  }
}

const state = loadState();

// ---- Embedded in VOICE (?embed=1): the student's view, set up from the link ---------------------------------
//   ?embed=1&patient=maria&avatar=vidu|3d|2d&task=naming|completion&record=0|1&feedback=0|1&emotion=0|1|live&movement=0|1|live&key=…
const EMBED = new URLSearchParams(location.search);
const embedMode = EMBED.get('embed') === '1';
// the patient and avatar can come from the link in the full app too (…&patient=maria&avatar=vidu): a hosted demo
// link opens on the right patient, whatever this browser used last
if (state.profiles[EMBED.get('patient')]) state.profileId = EMBED.get('patient');
const linkAvatar = { '2d': 'local' }[EMBED.get('avatar')] ?? EMBED.get('avatar');
if (['3d', 'local', 'vidu', 'heygen', 'live'].includes(linkAvatar)) {
  state.session.avatarMode = linkAvatar;
  if (linkAvatar === 'vidu') state.session.stageShape = 'wide'; // the photo of her at the table is landscape
}
if (embedMode) {
  if (TASKS.some((t) => t.id === EMBED.get('task'))) state.taskId = EMBED.get('task');
  if (EMBED.has('record')) state.session.record = EMBED.get('record') !== '0';
  if (EMBED.has('feedback')) state.session.coach.pace = state.session.coach.face = state.session.coach.expression = state.session.coach.movement = EMBED.get('feedback') !== '0';
  // the expression estimate: tracked (and sent to VOICE) unless emotion=0; shown live to the student only with emotion=live
  if (EMBED.has('emotion')) state.session.coach.expression = EMBED.get('emotion') !== '0';
  state.session.coach.expressionLive = EMBED.get('emotion') === 'live';
  // the student's movements: the same (movement=0 off, movement=live shown to the student)
  if (EMBED.has('movement')) state.session.coach.movement = EMBED.get('movement') !== '0';
  state.session.coach.movementLive = EMBED.get('movement') === 'live';
  if (['gemini', 'vertex'].includes(EMBED.get('backend'))) state.session.backend = EMBED.get('backend');
  state.tab = 'task';
  document.body.classList.add('embed');
}

// ---- A student's own sign-in link (?s=…, classroom.js): the student's view, set up by the instructor's assignment.
// Only what practice needs; no results: the session goes to the instructor, who releases feedback and a score.
const studentMode = Boolean(STUDENT_TOKEN);
if (studentMode) {
  state.tab = 'task';
  state.session.record = true;
  document.body.classList.add('embed', 'student');
}
let saveTimer;
function save() {
  if (studentMode) return; // the assignment's setup is never stored in this browser
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch {}
  }, 250);
}

// Runtime-only state
const rt = {
  config: null,
  live: null,
  mic: null,
  player: null,
  video: null,
  camera: null,
  cameraTimer: null,
  active: false,
  connecting: false,
  cancelled: false,
  sessionAvatarMode: null,
  sessionVad: null,
  muted: false,
  pttDown: false,
  learnerTurn: null,
  patientTurn: null,
  lastPatientTurn: null,
  awaiting: false,
  awaitTimer: null,
  learnerVoice: false,
  voiceStartAt: 0,
  lastVoiceAt: 0,
  patientSpeaking: false,
  turnDone: true,
  pendingMotion: null,
  lastCodes: null,
  state: 'idle',
  cardShown: false,
  customAvatar: null,
  task: { started: false, index: 0, record: null, timer: null },
  droppedPcm: 0,
  timerInterval: null,
  editorCode: 3,
  previewing: false,
  seenKeys: new Set(),
};

const evidence = new EvidenceRecorder();
const bubbles = new WeakMap();
const closedTurns = new WeakSet();

// ===========================================================================
// DOM helpers

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries(
  [
    'stage', 'localAvatar', 'avatar3d', 'avatarLoading', 'avatarVideo', 'avatarTremor', 'avatarCard', 'videoPlaceholder', 'stimulus', 'cameraPreview', 'recBadge', 'recTime', 'exprChip', 'moveChip', 'coachToast', 'statePill', 'stageName',
    'stageTimer', 'stageCodes', 'stageNotice', 'startBtn', 'stopBtn', 'muteBtn', 'pttBtn', 'micLabel', 'micMeter',
    'textForm', 'textInput', 'sendTextBtn', 'transcript', 'keyBadge', 'connBadge', 'restartNote',
  ].map((id) => [id, $(id)]),
);

const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'hidden', 'multiple']);

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (PROPS.has(k)) node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) node.append(c instanceof Node ? c : String(c));
  return node;
}

/** replaceChildren that skips null/false (optional sections) and flattens arrays. */
function fill(node, ...children) {
  node.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));
}

const group = (title, ...children) => h('section', { class: 'group' }, title ? h('h3', {}, title) : null, ...children);
const note = (text, cls = '') => h('p', { class: `note ${cls}` }, text);

function range({ label, min, max, step = 1, value, format = (v) => String(v), onInput }) {
  const out = h('output', {}, format(value));
  const input = h('input', { type: 'range', min, max, step, value: String(value) });
  input.addEventListener('input', () => {
    const v = Number(input.value);
    out.textContent = format(v);
    onInput(v);
  });
  return h('label', { class: 'field' }, h('span', { class: 'label' }, h('span', {}, label), out), input);
}

function select({ label, options, value, onChange, disabled }) {
  const sel = h('select', { disabled }, options.map(([v, l]) => h('option', { value: v }, l)));
  sel.value = value;
  sel.addEventListener('change', () => onChange(sel.value));
  return label ? h('label', { class: 'field' }, h('span', { class: 'label' }, label), sel) : sel;
}

function check({ label, checked, onChange, disabled }) {
  const input = h('input', { type: 'checkbox', checked, disabled });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'field inline' }, input, h('span', {}, label));
}

function textInput({ label, value, onInput, multiline, rows = 3, placeholder, mono, readonly, type = 'text' }) {
  const input = multiline
    ? h('textarea', { rows, placeholder, class: mono ? 'mono' : null, readonly })
    : h('input', { type, placeholder, readonly });
  input.value = value ?? '';
  if (onInput) input.addEventListener('input', () => onInput(type === 'number' ? Number(input.value) : input.value));
  return label ? h('label', { class: 'field' }, h('span', { class: 'label' }, label), input) : input;
}

function colorField({ label, value, swatches = [], onInput }) {
  const input = h('input', { type: 'color', value });
  input.addEventListener('input', () => onInput(input.value));
  const sw = swatches.map((c) =>
    h('button', {
      class: 'swatch',
      type: 'button',
      title: c,
      style: `background:${c}`,
      onclick: () => {
        input.value = c;
        onInput(c);
      },
    }),
  );
  return h('div', { class: 'field' }, h('span', { class: 'label' }, label), h('div', { class: 'row' }, input, h('div', { class: 'swatches' }, sw)));
}

const button = (label, onclick, { cls = 'btn small', disabled, title } = {}) => h('button', { class: cls, type: 'button', onclick, disabled, title }, label);

// ===========================================================================
// Avatar

const avatar2d = new LocalAvatar(els.localAvatar, state.tuning);
let avatar3d = null;

/** Presentation calls go to every avatar renderer that exists; only the visible one is drawn. */
const forEachAvatar = (fn) => {
  fn(avatar2d);
  if (avatar3d) fn(avatar3d);
};
const avatar = {
  setState: (v) => forEachAvatar((a) => a.setState(v)),
  setEmotion: (code, intensity) => forEachAvatar((a) => a.setEmotion(code, intensity)),
  releaseEmotion: () => forEachAvatar((a) => a.releaseEmotion()),
  playMotion: (code, amplitude) => forEachAvatar((a) => a.playMotion(code, amplitude)),
  setAnalyser: (analyser) => {
    rt.analyser = analyser;
    forEachAvatar((a) => a.setAnalyser(analyser));
  },
  setLipSync: (timeline, clock) => {
    rt.lipClock = clock;
    avatar2d.setLipSync(timeline, clock, () => state.tuning3d.lipSync);
    avatar3d?.setLipSync(timeline, clock);
  },
  setLearnerSpeaking: (on) => forEachAvatar((a) => a.setLearnerSpeaking(on)),
  stopPreview: () => {
    avatar2d.preview(null);
    avatar3d?.preview(null);
  },
};

function applyTuning() {
  avatar2d.setTuning(state.tuning);
  save();
}

function applyTuning3d() {
  avatar3d?.setTuning(state.tuning3d);
  applyLipSyncSettings();
  save();
}

// ---- Lip sync ---------------------------------------------------------------
// Model audio is analysed into a viseme timeline as it is scheduled, and the
// output transcription is aligned to it (lipsync.js). Settings live in
// tuning3d.lipSync and apply to the 2D and 3D avatars alike.

function applyLipSyncSettings() {
  const L = state.tuning3d.lipSync;
  if (rt.player) rt.player.lookahead = L.lookaheadMs / 1000;
  if (rt.lipsync) rt.lipsync.useTranscript = L.transcript;
}

/**
 * Hold the start of a reply until its transcript arrives (once per turn), if enabled.
 * Gemini sometimes sends no transcript at all; after such a reply, later replies
 * do not wait until a transcript shows up again.
 */
function maybeHoldForTranscript(turn) {
  const L = state.tuning3d.lipSync;
  if (!turn || turn.text || rt.lipHoldTurn === turn || rt.lipNoTranscript || !L.transcript || !(L.waitForTranscriptMs > 0)) return;
  rt.lipHoldTurn = turn;
  rt.player.hold(L.waitForTranscriptMs, (reason, ms) => evidence.event('lip_sync_wait', { turn: turn.idx ?? null, ms: Math.round(ms), reason }));
}

/** Stream a bundled Gemini recording (audio + transcript, with their recorded timing) through the player. */
async function playSampleSpeech(id) {
  const player = ensurePlayer();
  await player.resume();
  const [wav, meta] = await Promise.all([
    fetch(`test-assets/lipsync/${id}.wav`).then((r) => r.arrayBuffer()),
    fetch(`test-assets/lipsync/${id}.json`).then((r) => r.json()),
  ]);
  const view = new DataView(wav, 44);
  const pcm = new Float32Array(view.byteLength >> 1);
  for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(i * 2, true) / 0x8000;
  for (const timer of rt.sampleTimers ?? []) clearTimeout(timer);
  player.flush();
  rt.lipsync.clear();
  const L = state.tuning3d.lipSync;
  const turn = { idx: 'sample', text: '' };
  let offset = 0;
  rt.sampleTimers = [];
  meta.chunks.forEach(({ at, samples }) => {
    const start = offset;
    offset += samples;
    rt.sampleTimers.push(
      setTimeout(() => {
        if (L.transcript && L.waitForTranscriptMs > 0 && !turn.text && rt.lipHoldTurn !== turn) {
          rt.lipHoldTurn = turn;
          player.hold(L.waitForTranscriptMs);
        }
        player.enqueueSamples(pcm.subarray(start, start + samples), meta.sampleRate);
      }, at * 1000),
    );
  });
  meta.transcript.forEach(({ at, text }) =>
    rt.sampleTimers.push(
      setTimeout(() => {
        turn.text += text;
        rt.lipsync.addText(text);
        if (player.holding) player.release('transcript');
      }, at * 1000),
    ),
  );
  const end = Math.max(...meta.chunks.map((c) => c.at), ...meta.transcript.map((t) => t.at));
  rt.sampleTimers.push(setTimeout(() => rt.lipsync.endTurn(), end * 1000 + 50));
  return meta;
}

function ensure3d() {
  if (!avatar3d) {
    avatar3d = new Avatar3D(els.avatar3d, state.tuning3d);
    if (rt.analyser) avatar3d.setAnalyser(rt.analyser);
    if (rt.lipsync) avatar3d.setLipSync(rt.lipsync, rt.lipClock);
    avatar3d.setState(rt.state ?? 'idle');
  }
  return avatar3d;
}

function currentCharacterId() {
  const p = currentProfile();
  const id = p.character ?? (p.id === 'ben' ? 'ben' : 'maria');
  return CHARACTERS[id] || state.customCharacters.some((c) => c.id === id) ? id : 'maria';
}

function showAvatarLoading(text) {
  els.avatarLoading.textContent = text;
  els.avatarLoading.hidden = false;
}

/** Load the current profile's 3D character (serialised, so rapid changes cannot interleave). */
function syncCharacter(force = false) {
  rt.characterQueue = (rt.characterQueue ?? Promise.resolve()).then(async () => {
    if (state.session.avatarMode !== '3d' && !force) return;
    const id = currentCharacterId();
    if (!force && rt.loadedCharacter === id) return;
    const av = ensure3d();
    try {
      showAvatarLoading('Loading the 3D patient…');
      const { info, report } = await loadCharacter(av, id, state.customCharacters, showAvatarLoading);
      rt.loadedCharacter = id;
      rt.characterInfo = info;
      rt.characterReport = report ?? null;
      av.setEmotion(0);
    } catch (err) {
      console.error(err);
      rt.loadedCharacter = null;
      notice(`Could not load the 3D patient: ${err.message}`, 'danger');
    } finally {
      els.avatarLoading.hidden = true;
    }
    if (!$('panel-avatar').hidden) renderAvatarPanel();
  });
  return rt.characterQueue;
}

function applyAvatarMode() {
  const mode = rt.active || rt.connecting ? rt.sessionAvatarMode : state.session.avatarMode;
  const live = mode === 'live' || mode === 'heygen' || mode === 'vidu';
  const streaming = Boolean(rt.video || rt.heygen?.video);
  els.localAvatar.hidden = mode !== 'local';
  els.avatar3d.hidden = mode !== '3d';
  els.avatarVideo.hidden = !live || !streaming;
  els.videoPlaceholder.hidden = !live || streaming;
  const [title, detail] = mode === 'heygen' ? [`HeyGen LiveAvatar · ${currentProfile().name}`, 'Press Start session: this face comes alive and speaks with Gemini\'s voice.'] : mode === 'vidu' ? [`Vidu S2 · ${currentProfile().name}`, 'Press Start session: Vidu brings this image to life with Gemini\'s voice.'] : ['Gemini Live Avatar', 'Video from the model appears here once the session starts.'];
  els.videoPlaceholder.querySelector('strong').textContent = title;
  els.videoPlaceholder.querySelector('span').textContent = detail;
  // HeyGen: show the chosen avatar's still before the session starts
  let still = '';
  if (mode === 'heygen') {
    if (rt.config?.liveAvatar && !rt.heygenAvatars) loadHeygenAvatars();
    const id = state.session.heygen.sandbox ? SANDBOX_AVATAR : heygenAvatarFor(currentProfile());
    const a = [...(rt.heygenAvatars?.mine ?? []), ...(rt.heygenAvatars?.public ?? [])].find((x) => x.id === id);
    const full = /fullbody/i.test(a?.name ?? '');
    const wide = state.session.stageShape === 'wide';
    if (a?.previewUrl) still = `linear-gradient(to bottom, rgba(0,0,0,0) 55%, rgba(0,0,0,0.75)), url("${a.previewUrl}") ${full ? (wide ? '50% 8% / 100% auto' : '50% 0% / 210% auto') : '50% 30% / cover'} no-repeat`;
  }
  if (mode === 'vidu') {
    const src = viduImageFor(currentProfile());
    if (src) still = `linear-gradient(to bottom, rgba(0,0,0,0) 55%, rgba(0,0,0,0.75)), url("${src}") 50% 25% / cover no-repeat`;
  }
  els.videoPlaceholder.style.background = still;
  els.videoPlaceholder.classList.toggle('with-still', Boolean(still));
  if (mode === '3d') {
    ensure3d().setVisible(true);
    syncCharacter();
  } else {
    avatar3d?.setVisible(false);
    els.avatarLoading.hidden = true;
  }
  applyFraming();
}

/** Portrait (5:6) or widescreen (16:9) stage; the 3D view reframes itself when its box changes size. */
function applyStageShape() {
  const shape = state.session.stageShape === 'wide' ? 'wide' : 'portrait';
  if (els.stage.dataset.shape !== shape) els.stage.dataset.shape = shape;
  applyFraming();
}

function applyFraming() {
  const v = els.avatarVideo;
  if (rt.heygen?.provider === 'vidu' || (!rt.active && state.session.avatarMode === 'vidu')) {
    const g = state.session.vidu;
    v.style.objectFit = 'cover';
    v.style.objectPosition = '50% 25%';
    v.style.transformOrigin = '50% 25%';
    v.style.transform = `translateY(${g.offsetY ?? 0}%) scale(${g.zoom ?? 1})`;
    applyTremorSetting();
    return;
  }
  if (rt.heygen || (!rt.active && state.session.avatarMode === 'heygen')) {
    // HeyGen: seated avatars are landscape; "Fullbody" ones are portrait with the face near the top.
    // Fill the stage and keep the face in view; zoom and offset fine-tune it.
    const g = state.session.heygen;
    const portrait = v.videoHeight > v.videoWidth;
    const wide = state.session.stageShape === 'wide'; // a 16:9 stage already shows a portrait video's top third
    v.style.objectFit = 'cover';
    v.style.objectPosition = portrait ? '50% 0%' : '50% 30%';
    v.style.transformOrigin = portrait ? '50% 8%' : '50% 30%';
    v.style.transform = `translateY(${g.offsetY ?? 0}%) scale(${(portrait ? (wide ? 1 : 2.1) : 1.05) * (g.zoom ?? 1)})`;
    return;
  }
  const f = state.session.framing;
  v.style.objectFit = f.fit;
  v.style.objectPosition = '';
  v.style.transformOrigin = '';
  v.style.transform = `translateY(${f.offsetY}%) scale(${f.zoom})`;
}

function updateStageName() {
  els.stageName.textContent = currentProfile().name;
}

// ===========================================================================
// Patient state (pill + avatar presentation)

function updatePatientState() {
  const st = !rt.active
    ? 'idle'
    : rt.patientSpeaking
      ? 'speaking'
      : rt.learnerVoice || rt.pttDown
        ? 'listening'
        : rt.awaiting
          ? 'thinking'
          : 'idle';
  if (st === rt.state) return;
  rt.state = st;
  avatar.setState(st);
  els.statePill.dataset.state = st;
  els.statePill.textContent = { idle: 'Idle', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' }[st];
}

function setAwaiting(on) {
  rt.awaiting = on;
  clearTimeout(rt.awaitTimer);
  if (on) {
    rt.awaitTimer = setTimeout(() => {
      rt.awaiting = false;
      updatePatientState();
    }, 8000);
  }
  updatePatientState();
}

// ===========================================================================
// Setup message

function currentProfile() {
  return state.profiles[state.profileId] ?? state.profiles.ben;
}

function currentTask() {
  return TASKS.find((t) => t.id === state.taskId) ?? TASKS[0];
}

function buildSetup() {
  const s = state.session;
  const p = currentProfile();
  const video = s.avatarMode === 'live';

  const aad = {};
  if (s.vadMode === 'ptt') aad.disabled = true;
  else {
    if (s.startSensitivity !== 'START_SENSITIVITY_UNSPECIFIED') aad.startOfSpeechSensitivity = s.startSensitivity;
    if (s.endSensitivity !== 'END_SENSITIVITY_UNSPECIFIED') aad.endOfSpeechSensitivity = s.endSensitivity;
    if (s.prefixPaddingMs > 0) aad.prefixPaddingMs = s.prefixPaddingMs;
    if (s.silenceDurationMs > 0) aad.silenceDurationMs = s.silenceDurationMs;
  }

  const setup = {
    model: s.model,
    generationConfig: {
      responseModalities: [video ? 'VIDEO' : 'AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: p.voice } } },
      ...(s.temperatureOverride ? { temperature: voiceTemperature(s.temperature) } : {}),
    },
    systemInstruction: { parts: [{ text: buildSystemPrompt(p, { emitCodes: s.emitCodes, scene: sessionScene() }) }] },
    realtimeInputConfig: {
      automaticActivityDetection: aad,
      activityHandling: s.bargeIn ? 'START_OF_ACTIVITY_INTERRUPTS' : 'NO_INTERRUPTION',
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    contextWindowCompression: { slidingWindow: {} },
    sessionResumption: {},
  };
  const scene = sessionScene();
  const tools = [...(s.emitCodes ? [PATIENT_STATE_TOOL] : []), ...(scene ? [objectTool(scene)] : [])];
  if (tools.length) setup.tools = [{ functionDeclarations: tools }];
  if (video) {
    setup.avatarConfig =
      s.avatarSource === 'custom' && rt.customAvatar
        ? { customizedAvatar: { imageData: rt.customAvatar.base64, imageMimeType: 'png' } }
        : { avatarName: s.avatarName || 'Ben' };
  }
  return { setup };
}

function setupForDisplay() {
  const msg = buildSetup();
  const img = msg.setup.avatarConfig?.customizedAvatar;
  if (img) img.imageData = `<${Math.round((img.imageData.length * 0.75) / 1024)} KB base64 PNG>`;
  msg.setup.systemInstruction.parts[0].text = `<${msg.setup.systemInstruction.parts[0].text.length} chars — see Patient tab>`;
  return JSON.stringify(msg, null, 2);
}

function avatarSummary() {
  const s = state.session;
  if (s.avatarMode === '3d') {
    const id = currentCharacterId();
    const custom = state.customCharacters.find((c) => c.id === id);
    return { mode: '3d', character: id, label: CHARACTERS[id]?.label ?? custom?.name, kind: CHARACTERS[id] ? 'rocketbox' : custom?.kind, rigFamily: rt.characterInfo?.rigFamily, tuning: state.tuning3d };
  }
  if (s.avatarMode === 'vidu') return { mode: 'vidu', provider: 'Vidu S2-Avatar (Component Edition)', model: s.vidu.model, image: rt.viduImages?.[currentProfile().id] ? 'uploaded' : VIDU_REFERENCE[currentProfile().id] ? 'reference photo' : null, startDelayMs: s.vidu.startDelayMs, sendStudentWords: s.vidu.sendStudentWords === true, sendCodes: s.vidu.sendCodes, matchActions: s.vidu.matchActions === true, objectMode: s.vidu.objectMode, tableObjects: sessionScene()?.map((o) => o.name) ?? [] };
  if (s.avatarMode === 'heygen') return { mode: 'heygen', provider: 'HeyGen LiveAvatar (LITE)', avatarId: s.heygen.sandbox ? SANDBOX_AVATAR : heygenAvatarFor(currentProfile()), quality: s.heygen.quality, sandbox: s.heygen.sandbox };
  if (s.avatarMode !== 'live') return { mode: 'local', tuning: state.tuning };
  return s.avatarSource === 'custom' && rt.customAvatar
    ? { mode: 'live', source: 'custom', image: { name: rt.customAvatar.name, width: rt.customAvatar.width, height: rt.customAvatar.height } }
    : { mode: 'live', source: 'preset', avatarName: s.avatarName };
}

function markSetupDirty() {
  if (rt.active) els.restartNote.hidden = false;
}

// ===========================================================================
// Session lifecycle

function ensurePlayer() {
  if (!rt.player) {
    rt.lipsync = new LipSyncTimeline();
    rt.player = new PcmPlayer({
      onStart: () => onPatientSpeaking(true),
      onEnd: () => onPatientSpeaking(false),
      onChunk: (samples, startTime, rate) => rt.lipsync.push(samples, startTime, rate),
    });
    avatar.setAnalyser(rt.player.analyser);
    avatar.setLipSync(rt.lipsync, () => rt.player.heardTime());
    applyLipSyncSettings();
  }
  return rt.player;
}

function describeError(msg) {
  const project = /project (\d+)/.exec(msg)?.[1];
  const where = project ? ` (Google Cloud project ${project})` : '';
  const keySteps = [];
  if (/SERVICE_DISABLED/.test(msg)) keySteps.push(`the Gemini API (“Generative Language API”) is turned off in the project that owns the key${where}`);
  if (/API_KEY_SERVICE_BLOCKED|Requests to this API/.test(msg)) keySteps.push('the key’s API restrictions do not include the Gemini API');
  if (/ACCESS_TOKEN_EXPIRED|invalid authentication credentials|Expected OAuth 2 access token/i.test(msg)) {
    return 'The Google Cloud access token was rejected; tokens expire after about an hour. In Cloud Shell run “gcloud auth print-access-token” again, paste it after GOOGLE_CLOUD_ACCESS_TOKEN= in .env, save, and start the session again (no server restart needed).';
  }
  if (/PERMISSION_DENIED|aiplatform\.|does not have permission/i.test(msg) && state.session.backend === 'vertex') {
    return `Google Cloud signed you in but your account lacks permission to use Agent Platform in this project (“${msg}”). Ask the project owner to grant you the Vertex AI User role.`;
  }
  // Google cuts close reasons at 123 bytes, so this usually ends mid-model-name
  const missingModel = /Publisher model `projects\/[^/]+\/locations\/([^/]+)\/publishers\/google\/models\/([^`]*)/.exec(msg);
  if (missingModel) {
    const [, location, model] = missingModel;
    const name = LIVE_MODELS.find((m) => m.startsWith(model) && model.length > 10) ?? (model.length > 10 ? `${model}…` : state.session.model);
    return `Google Cloud cannot serve ${name} to this project in ${location}: the model was not found or the project has no access (models in private preview need the project to be allowlisted). Pick ${LIVE_MODELS[0]} under Session → Model and start again.`;
  }
  if (/API keys are not supported by this API/i.test(msg)) {
    return 'Agent Platform rejected the API key because it is not bound to a service account. In Google Cloud Console → Credentials → your key, bind it to a service account that has the Vertex AI User (Agent Platform User) role, save, wait a few minutes, then try again.';
  }
  if (keySteps.length) {
    return `Google rejected the API key: ${keySteps.join(', and ')}. Fix it in the Google Cloud Console, or create a new key at aistudio.google.com/apikey, then restart the server. Session → “Check API key” shows the details.`;
  }
  if (/NotAllowedError|Permission denied|not allowed/i.test(msg)) return 'Microphone permission was denied. Allow microphone access for localhost and try again.';
  if (/API key not valid|API_KEY_INVALID|api key/i.test(msg)) return `The Gemini API rejected the key (“${msg}”). Check GEMINI_API_KEY in .env and restart the server.`;
  if (/avatar/i.test(msg) && state.session.backend === 'gemini') {
    return `The Gemini Developer API rejected the Live Avatar setup (“${msg}”). Live Avatar video is documented only for the Google Cloud backend; the local avatar works with your API key.`;
  }
  if (/GOOGLE_CLOUD|Application Default Credentials|Could not load the default credentials/i.test(msg)) {
    return `Google Cloud auth failed (“${msg}”). Set GOOGLE_CLOUD_ACCESS_TOKEN or configure Application Default Credentials, then restart the server.`;
  }
  return `Could not start the session: ${msg}`;
}

async function startSession() {
  if (rt.active || rt.connecting) return;
  const s = state.session;
  const b = rt.config?.backends ?? {};
  if (rt.config?.needsKey) {
    notice(typeof rt.config.needsKey === 'string' ? rt.config.needsKey : 'This copy of the lab needs its access key: open it with the full link (…?key=…).', 'danger');
    return;
  }
  if (!b[s.backend]) {
    notice(
      s.backend === 'gemini'
        ? 'GEMINI_API_KEY is not configured. Add it to .env and restart the server (npm start).'
        : 'GOOGLE_CLOUD_PROJECT is not configured. Add it to .env and restart the server.',
      'danger',
    );
    return;
  }
  if (s.avatarMode === 'live' && s.avatarSource === 'custom' && !rt.customAvatar) {
    notice('Choose a custom avatar image in the Avatar tab, or switch to a preset avatar.', 'warn');
    return;
  }

  rt.connecting = true;
  rt.cancelled = false;
  rt.sessionAvatarMode = s.avatarMode;
  rt.sessionVad = s.vadMode;
  hideNotice();
  updateControls();

  try {
    // resume() can stay pending without a user gesture; never let it block the session start.
    await Promise.race([ensurePlayer().resume(), new Promise((r) => setTimeout(r, 1500))]);
    if (s.avatarMode === 'live') {
      els.avatarVideo.muted = false;
      // No onSpeaking here: Live Avatar streams idle video between turns, so
      // "video is playing" does not mean "patient is talking". Turns drive it instead.
      rt.video = new AvatarVideoPlayer(els.avatarVideo, {
        onLog: (message) => evidence.event('video_log', { message }),
      });
      if (!rt.video.supported) throw new Error('This browser has no Media Source Extensions, so Live Avatar video cannot play here.');
    }
    applyAvatarMode();

    rt.paceCoach = s.coach?.pace ? new PaceCoach({ threshold: Number(s.coach.paceThreshold) || 4.6 }) : null;
    rt.paceMark = { syllables: 0, speechFrames: 0 };
    rt.mic = new MicStreamer({ onChunk: (b64) => rt.live?.sendAudio(b64), onLevel: onMicLevel, onPcm: onMicPcm });
    let micError = null;
    try {
      // An unanswered permission prompt would otherwise keep the session on "Connecting…" forever.
      await Promise.race([
        rt.mic.start(),
        new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('no answer to the microphone permission prompt'), { name: 'Timeout' })), 15000)),
      ]);
    } catch (err) {
      micError = err;
      rt.mic.stop();
      rt.mic = null;
    }
    // the student's camera for the session recording and the facial feedback, asked together with the mic
    rt.recCamera = null;
    rt.recCameraError = null;
    rt.expressionSummary = null;
    rt.movementSummary = null;
    if (s.record || s.coach?.face || s.coach?.expression || s.coach?.movement) {
      try {
        rt.recCamera = await Promise.race([
          navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } }),
          new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('no answer to the camera permission prompt'), { name: 'Timeout' })), 15000)),
        ]);
      } catch (err) {
        rt.recCameraError = err;
      }
    }

    const p = currentProfile();
    evidence.start({
      backend: s.backend,
      model: s.model,
      avatarMode: s.avatarMode,
      avatar: avatarSummary(),
      voice: p.voice,
      profile: {
        id: p.id,
        name: p.name,
        summary: `${p.severity} ${APHASIA_TYPES[p.aphasiaType]?.label ?? p.aphasiaType} aphasia`,
        systemPrompt: buildSystemPrompt(p, { emitCodes: s.emitCodes }),
      },
      settings: structuredClone(s),
      taskLabel: currentTask().label,
    });
    rt.droppedPcm = 0;
    rt.seenKeys.clear();

    if (s.avatarMode === 'heygen') await startHeygen();
    if (s.avatarMode === 'vidu') await startVidu();
    rt.live = new LiveSession({ backend: s.backend, query: rt.heygen ? { liveavatar: rt.heygen.id } : {} });
    rt.live.addEventListener('message', (e) => handleMessage(e.detail));
    rt.live.addEventListener('status', (e) => setConn(e.detail));
    rt.live.addEventListener('closed', (e) => onClosed(e.detail));
    rt.live.addEventListener('resumed', () => {
      evidence.event('session_resumed');
      sys('Session resumed');
    });
    await rt.live.connect(buildSetup());

    rt.active = true;
    if (studentMode) rt.studentLive = true;
    els.restartNote.hidden = true;
    clearTranscript();
    evidence.event('setup_complete');
    const presentation = { live: 'Live Avatar video', heygen: `HeyGen LiveAvatar${s.heygen.sandbox ? ' (sandbox, 1 min)' : ''}`, vidu: `Vidu S2 (${s.vidu.model})`, '3d': `3D patient (${avatarSummary().label ?? 'loading'})`, local: '2D avatar' }[s.avatarMode];
    sys(`Connected · ${s.model} · ${presentation} · voice ${p.voice}`);
    if (s.avatarMode === 'vidu') {
      const names = sessionScene()?.map((o) => o.name) ?? [];
      sys(names.length ? `On the table, she can pick up: ${names.join(', ')}.` : 'No objects on the table: she cannot pick anything up (Avatar tab → Find the objects on the table).');
    }
    rt.muted = false;
    rt.mic?.setForwarding(s.vadMode === 'auto');
    if (micError) {
      evidence.event('mic_unavailable', { message: micError.message });
      notice(`Microphone unavailable (${micError.name || micError.message}). The session continues with typed input; allow mic access for localhost to speak.`, 'warn');
    }
    if (s.camera) startCamera();
    startTimer();
    if (s.record) startRecording();
    if (s.coach?.face || s.coach?.expression || s.coach?.movement) startFaceCoach();
    rt.embedStarted = true;
    embedPost('session_started', { sessionId: evidence.session?.id ?? null, patient: p.name, avatarMode: s.avatarMode, task: state.taskId, recording: Boolean(s.record) });
  } catch (err) {
    if (!rt.cancelled && !err?.cancelled) {
      console.error(err);
      const msg = err?.message || String(err);
      evidence.event('error', { message: msg });
      notice(
        describeError(msg),
        'danger',
        s.avatarMode === 'live'
          ? [
              [
                'Use the local avatar',
                () => {
                  state.session.avatarMode = 'local';
                  save();
                  renderAvatarPanel();
                  applyAvatarMode();
                  hideNotice();
                },
              ],
            ]
          : null,
      );
    }
    stopFaceCoach(); // its summary goes in the evidence before the session closes
    evidence.end();
    teardown();
  } finally {
    rt.connecting = false;
    applyAvatarMode();
    updateControls();
    updatePatientState();
  }
}

function stopSession() {
  if (rt.connecting) rt.cancelled = true;
  const wasActive = rt.active;
  stopFaceCoach();
  evidence.end();
  teardown();
  if (wasActive) sys('Session ended');
  renderEvidencePanel();
}

function teardown() {
  if (rt.embedStarted) {
    rt.embedStarted = false;
    embedPost('session_ended', { summary: evidence.stats(), evidence: JSON.parse(JSON.stringify(evidence.toJSON())) });
  }
  stopFaceCoach();
  const recording = stopRecording(); // first: before the mic and the patient's audio go away
  if (studentMode && rt.studentLive) {
    rt.studentLive = false;
    submitStudentSession(recording);
  }
  rt.live?.close();
  rt.live = null;
  rt.mic?.stop();
  rt.mic = null;
  stopCamera();
  rt.player?.flush();
  rt.lipsync?.clear();
  rt.lipNoTranscript = false;
  rt.lipHoldTurn = null;
  rt.video?.destroy();
  rt.video = null;
  stopHeygen();
  rt.active = false;
  rt.pttDown = false;
  rt.learnerVoice = false;
  rt.patientSpeaking = false;
  rt.replying = false;
  rt.pendingMotion = null;
  setAwaiting(false);
  closeTurns();
  stopTimer();
  hideStimulus();
  clearInterval(rt.task.timer);
  rt.task = { started: false, index: 0, record: null, timer: null };
  avatar.setLearnerSpeaking(false);
  avatar.releaseEmotion();
  els.micMeter.style.width = '0';
  els.pttBtn.classList.remove('active');
  setConn('Offline');
  applyAvatarMode();
  updatePatientState();
  updateControls();
}

function onClosed({ code, reason, willResume, beforeSetup }) {
  if (beforeSetup) return; // handled by connect()'s rejection
  evidence.event('connection_closed', { code, reason });
  if (willResume) {
    sys(`Connection dropped (${code}); resuming…`);
    return;
  }
  if (rt.active) {
    if (/insufficient model resources|resource.?exhausted|overloaded|try again later/i.test(reason ?? '')) {
      // Google's capacity for the model ran out for a moment: nothing to fix here, just start again
      notice('Google has no free capacity for the Gemini Live model at the moment (“Insufficient model resources”). This is on Google’s side and usually clears within a minute or two. Start the session again.', 'warn', [['Start again', () => startSession()]]);
    } else notice(`The session was closed by the server (${code}${reason ? `: ${reason}` : ''}).`, code === 1000 ? 'warn' : 'danger');
    stopFaceCoach(); // its summary goes in the evidence before the session closes
    evidence.end();
    teardown();
    renderEvidencePanel();
  }
}

function setConn(text) {
  els.connBadge.textContent = text;
  els.connBadge.dataset.tone = /^(Connected|Resumed)/.test(text) ? 'ok' : text === 'Offline' ? 'idle' : 'warn';
}

let timerStart = 0;
function startTimer() {
  stopTimer();
  timerStart = performance.now();
  rt.timerInterval = setInterval(() => {
    els.stageTimer.textContent = fmt(performance.now() - timerStart);
    if (rt.video && !$('panel-avatar').hidden) updateAvatarStats();
  }, 500);
}
function stopTimer() {
  clearInterval(rt.timerInterval);
}

// ===========================================================================
// Server messages

const KNOWN_KEYS = new Set(['setupComplete', 'serverContent', 'toolCall', 'toolCallCancellation', 'goAway', 'sessionResumptionUpdate', 'usageMetadata', 'liveAvatarEvent', 'voiceActivity', 'disclaimerCut']);

function handleMessage(msg) {
  for (const key of Object.keys(msg)) {
    if (!KNOWN_KEYS.has(key) && !rt.seenKeys.has(key)) {
      rt.seenKeys.add(key);
      evidence.event('unknown_message', { key });
    }
  }

  const sc = msg.serverContent;
  if (sc) {
    if (sc.interrupted) onInterrupted();
    if (sc.inputTranscription?.text) onLearnerText(sc.inputTranscription.text);
    for (const part of sc.modelTurn?.parts ?? []) {
      if (part.inlineData?.data) routeInline(part.inlineData);
    }
    if (sc.outputTranscription?.text) onPatientText(sc.outputTranscription.text);
    if (sc.turnComplete) closePatientTurn(false);
  }
  if (msg.toolCall) onToolCall(msg.toolCall);
  if (msg.toolCallCancellation) evidence.event('tool_call_cancelled', { ids: msg.toolCallCancellation.ids });
  if (msg.goAway) {
    evidence.event('go_away', { timeLeft: msg.goAway.timeLeft });
    sys(`Server will close this connection soon (${msg.goAway.timeLeft ?? '?'}); resuming automatically`);
  }
  if (msg.usageMetadata) evidence.usage = msg.usageMetadata;
  if (msg.liveAvatarEvent) onLiveAvatarEvent(msg.liveAvatarEvent);
  if (msg.disclaimerCut) {
    // the relay cut Gemini's own "not medical advice" line from the end of this reply (disclaimer-guard.js)
    const turn = rt.patientTurn ?? rt.lastPatientTurn;
    evidence.event('disclaimer_removed', { turn: turn?.idx ?? null });
    if (turn) {
      turn.disclaimerRemoved = true;
      updateBubble(turn);
    }
  }
}

function routeInline({ mimeType = '', data }) {
  const mt = mimeType.toLowerCase();
  let bytes = null;
  let isVideo = mt.startsWith('video/');
  if (!isVideo && !mt.startsWith('audio/')) {
    bytes = base64ToBytes(data);
    isVideo = sniffMp4(bytes) !== null;
  }
  // Audio only arrives while the patient speaks, so it opens a turn. Video does
  // not: it streams continuously, and the output transcription opens the turn.
  if (!isVideo) onPatientOutput();
  if (isVideo) {
    if (rt.video) rt.video.append(bytes ?? base64ToBytes(data));
    else if (!rt.seenKeys.has('unexpected-video')) {
      rt.seenKeys.add('unexpected-video');
      evidence.event('unexpected_video', { mimeType });
    }
    return;
  }
  if (rt.video?.carriesAudio) {
    rt.droppedPcm++; // the voice is already muxed into the avatar MP4
    return;
  }
  const rate = Number(/rate=(\d+)/.exec(mt)?.[1]) || 24000;
  if (audioCheck(rt.patientTurn, data, rate)) return;
  if (rt.heygen) return; // the relay sends this audio to HeyGen (and checks it for drones); the voice plays from the avatar's stream
  if (droneCheck(rt.patientTurn, data, rate)) return;
  const audio = trimHiss(rt.patientTurn, data, rate);
  if (!audio) return;
  maybeHoldForTranscript(rt.patientTurn);
  rt.player.enqueue(audio, rate);
}

// ---- HeyGen LiveAvatar: photoreal face lip-synced to Gemini's audio -------------------
// Gemini still plays the patient (prompt, aphasia behaviour, voice, 0–9 codes). The relay
// forwards Gemini's audio to LiveAvatar (LITE mode), which returns the avatar's video and
// that same voice over LiveKit, so the page plays the stream instead of the raw audio.

const SANDBOX_AVATAR = 'dd73ea75-1218-4ef3-92ce-606d5f7fbc0a'; // LiveAvatar's free one-minute sandbox avatar ("Wayne")

/** The patient's HeyGen avatar: their own choice, else the built-in profile's default. */
function heygenAvatarFor(p) {
  return p.heygenAvatarId || DEFAULT_PROFILES[p.id]?.heygenAvatarId || '';
}

async function startHeygen() {
  const s = state.session;
  const p = currentProfile();
  const avatarId = s.heygen.sandbox ? SANDBOX_AVATAR : heygenAvatarFor(p);
  if (!rt.config?.liveAvatar) throw new Error('HeyGen LiveAvatar is not set up: add LIVEAVATAR_API_KEY to .env (a developer key from app.liveavatar.com/developers), then start again.');
  if (!avatarId) throw new Error(`Choose a HeyGen avatar for ${p.name} in the Avatar tab (or tick Sandbox for a free one-minute test).`);
  setConn('Starting the HeyGen avatar…');
  const res = await fetch('/api/liveavatar/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ avatarId, sandbox: s.heygen.sandbox, quality: s.heygen.quality, pacing: p.pacing ?? null }) });
  const info = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(info.error || `HeyGen LiveAvatar: HTTP ${res.status}`);
  rt.heygen = { id: info.id, info, video: false, room: null };
  evidence.event('liveavatar_session', { sessionId: info.sessionId, avatarId, sandbox: info.sandbox, maxSeconds: info.maxSessionDuration });
  let lk;
  try {
    lk = await import('/vendor/livekit-client/dist/livekit-client.esm.mjs');
  } catch {
    throw new Error('The livekit-client package is missing. In the app folder run: npm install livekit-client');
  }
  const room = new lk.Room({ adaptiveStream: true, dynacast: true });
  rt.heygen.room = room;
  room.on(lk.RoomEvent.TrackSubscribed, (track) => {
    if (!rt.heygen) return;
    if (track.kind === 'video') {
      track.attach(els.avatarVideo);
      els.avatarVideo.onresize = applyFraming;
      els.avatarVideo.muted = true; // the voice comes on its own audio track
      rt.heygen.video = true;
      applyAvatarMode();
    } else if (track.kind === 'audio') {
      const el = track.attach();
      el.dataset.heygen = '1';
      document.body.append(el);
    }
  });
  room.on(lk.RoomEvent.Disconnected, () => {
    if (!rt.heygen) return;
    rt.heygen.video = false;
    applyAvatarMode();
  });
  await room.connect(info.livekitUrl, info.livekitToken);
}

function stopHeygen() {
  const h = rt.heygen;
  if (!h) return;
  rt.heygen = null;
  if (h.provider === 'vidu') return stopVidu(h);
  try {
    h.room?.disconnect();
  } catch {}
  document.querySelectorAll('audio[data-heygen]').forEach((a) => a.remove());
  els.avatarVideo.srcObject = null;
  fetch('/api/liveavatar/session/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: h.id }) }).catch(() => {});
}

function onLiveAvatarEvent(e) {
  switch (e.type) {
    case 'agent.speak_started':
      if (!rt.patientSpeaking) onPatientSpeaking(true);
      if (!rt.speechRec) startSpeechCheck();
      break;
    case 'agent.speak_ended':
    case 'agent.speak_interrupted':
      rt.micHoldUntil = performance.now() + 700;
      if (rt.patientSpeaking) onPatientSpeaking(false);
      setTimeout(regateMic, 720);
      stopSpeechCheck();
      break;
    case 'agent.state_updated': {
      // some replies only report the state change, not speak_started / speak_ended
      const st = e.newState ?? e.new_state;
      if (st === 'talking' && !rt.patientSpeaking) {
        onPatientSpeaking(true);
        startSpeechCheck();
      } else if ((st === 'idle' || st === 'listening') && (rt.patientSpeaking || rt.speechRec)) {
        rt.micHoldUntil = performance.now() + 700;
        onPatientSpeaking(false);
        setTimeout(regateMic, 720);
        stopSpeechCheck();
      }
      break;
    }
    case 'session.connected':
      evidence.event('liveavatar_connected');
      break;
    case 'reconnected':
      // HeyGen dropped its socket; the relay reopened it and resent the rest of the reply
      evidence.event('liveavatar_reconnected', { turn: rt.patientTurn?.idx ?? null, resumedFrom: e.resumedFrom ?? null });
      break;
    case 'drone_cut':
      evidence.event('drone_cut', { turn: rt.patientTurn?.idx ?? null, where: 'relay', sound: e.sound ?? null });
      audioFailed(rt.patientTurn ?? rt.lastPatientTurn, e.sound === 'hiss' ? 'hiss' : 'drone');
      break;
    case 'session.disconnected':
      evidence.event('liveavatar_disconnected');
      if (rt.active) notice(`The ${avatarProviderName()} session ended (${e.reason ? `${e.reason}: ` : ''}time limit, credits or connection). End the session and start it again.`, 'warn');
      break;
    case 'error':
      evidence.event('liveavatar_error', { type: e.error?.type ?? null, message: e.error?.message ?? null });
      if (e.error?.type !== 'video_starvation') notice(`${avatarProviderName()}: ${e.error?.message ?? 'error'}`, 'warn');
      break;
    case 'warning':
      evidence.event('liveavatar_warning', { type: e.warning?.type ?? null, message: e.warning?.message ?? null });
      break;
    case 'object.motion':
      // Vidu starts this hand action now (vidu.js playMotion): the drawn tremor follows it
      if (OBJECT_ACTIONS.includes(e.action)) rt.tremor?.action(e.action);
      if (e.action === 'look_at' && rt.cardQ) {
        // the bridge starts this look now (Vidu moves some seconds later): watchTable follows her from here
        rt.cardQ.started++;
        if (rt.cardLook?.n === rt.cardQ.started) rt.cardLook.startedAt = performance.now();
      }
      break;
  }
}

// ---- Vidu S2-Avatar (Component Edition): photoreal character from one image, lip-synced to Gemini's audio
// Same role as HeyGen LITE, and it shares HeyGen's runtime slot (rt.heygen, provider 'vidu'), so the
// mic gate, speaking state and drone handling work the same. The relay (vidu.js) sends Gemini's audio,
// both transcripts and the 0–9 codes to Vidu; Vidu pushes the character into an Aliyun RTC channel
// it manages, which this page joins to watch and hear (it publishes nothing).

const VIDU_REFERENCE = { maria: withKey('/api/vidu/reference/maria') }; // used when no image is stored for the patient
const ALIYUN_RTC_SDK = 'https://g.alicdn.com/apsara-media-box/imp-web-rtc/7.1.9/aliyun-rtc-sdk.js'; // the version Vidu's own example uses

function viduImageFor(p) {
  if (!rt.viduImages) {
    rt.viduImages = {};
    loadViduImages();
  }
  return rt.viduImages[p.id] ?? VIDU_REFERENCE[p.id] ?? null;
}

async function loadViduImages() {
  rt.viduScenes ??= {};
  for (const id of Object.keys(state.profiles)) {
    const uri = await blobStore.get(`vidu-image:${id}`);
    if (uri) rt.viduImages[id] = uri;
    const scene = await blobStore.get(`vidu-scene:${id}`);
    if (scene) rt.viduScenes[id] = scene;
    else if (!uri) await loadReferenceScene(id);
  }
  if (state.session.avatarMode === 'vidu') {
    applyAvatarMode();
    if (state.tab === 'avatar') renderAvatarPanel();
    ensureViduScene(currentProfile());
  }
}

/** The objects on the table in a patient's default photo (the server's reference scene), when no photo is uploaded. */
function loadReferenceScene(id) {
  if (!VIDU_REFERENCE[id] || rt.viduImages?.[id]) return Promise.resolve();
  rt.referenceScenes ??= {};
  return (rt.referenceScenes[id] ??= fetch(`/api/vidu/reference/${id}/scene`)
    .then((r) => (r.ok ? r.json() : null))
    .then((scene) => {
      if (scene?.objects && !rt.viduImages?.[id]) (rt.viduScenes ??= {})[id] = { objects: scene.objects, head: scene.head ?? null, reference: true };
    })
    .catch(() => {})
    .finally(() => delete rt.referenceScenes[id]));
}

/** A photo of the patient, scaled to at most 1920 px and stored per patient in this browser. */
async function setViduImage(p, file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const uri = canvas.toDataURL('image/jpeg', 0.92);
  rt.viduImages ??= {};
  rt.viduImages[p.id] = uri;
  await blobStore.put(`vidu-image:${p.id}`, uri);
  markSetupDirty();
  // Vidu animates the whole picture, so a landscape scene (e.g. 16:9, seated at a table) gets the widescreen stage
  const landscape = bitmap.width / bitmap.height > 1.3;
  if (landscape && state.session.stageShape !== 'wide') {
    state.session.stageShape = 'wide';
    save();
    applyStageShape();
  }
  applyAvatarMode();
  renderAvatarPanel();
  delete rt.viduScenes?.[p.id]; // a new picture: find its objects
  await blobStore.delete(`vidu-scene:${p.id}`);
  ensureViduScene(p);
}

async function clearViduImage(p) {
  delete rt.viduImages?.[p.id];
  delete rt.viduScenes?.[p.id];
  await blobStore.delete(`vidu-image:${p.id}`);
  await blobStore.delete(`vidu-scene:${p.id}`);
  await loadReferenceScene(p.id); // back to the default photo and its objects
  markSetupDirty();
  applyAvatarMode();
  renderAvatarPanel();
}

/**
 * The objects on the table in the patient's picture: Gemini (vision, /api/vidu/scene) names and boxes them;
 * each is cut out of the picture here, so Vidu can be handed that exact object when the patient picks it up.
 */
/**
 * Make sure the patient's picture has its objects found: a picture stored before the object finder existed,
 * or whose finding failed, gets it now. Returns a promise that settles when they are known.
 */
function ensureViduScene(p) {
  rt.viduSceneFinding ??= {};
  if (!rt.viduImages?.[p.id] || rt.viduScenes?.[p.id]) return Promise.resolve();
  return (rt.viduSceneFinding[p.id] ??= findViduScene(p).finally(() => delete rt.viduSceneFinding[p.id]));
}

async function findViduScene(p) {
  const uri = rt.viduImages?.[p.id];
  if (!uri) return;
  rt.viduSceneStatus = 'Finding the objects on the table…';
  renderAvatarPanel();
  try {
    const res = await fetch('/api/vidu/scene', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: uri }) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('could not read the picture'));
      i.src = uri;
    });
    const objects = out.objects.map((o) => ({ ...o, crop: cropObject(img, o.box) }));
    // a card standing on the table is the naming task's picture card: its front face found in the photo
    const card = objects.find((o) => /\bcard\b/.test(o.name));
    if (card) {
      const face = cardFace(imagePixels(img), card.box);
      if (face) Object.assign(card, { role: 'card', pickable: false, face });
    }
    const scene = { objects, foundAt: new Date().toISOString() };
    rt.viduScenes ??= {};
    rt.viduScenes[p.id] = scene;
    await blobStore.put(`vidu-scene:${p.id}`, scene);
    rt.viduSceneStatus = null;
    evidence.event('vidu_scene', { objects: objects.map((o) => o.name) });
    markSetupDirty();
  } catch (err) {
    rt.viduSceneStatus = `Could not find the objects: ${err.message}`;
  }
  renderAvatarPanel();
}

/**
 * Where an object stands, worked out from its box in the picture. The picture faces the patient, so her
 * left is the picture's right, and the clinician (on the camera's side) sees it the other way round.
 * Depth: the lower its base sits in the picture, the nearer the table's front edge (the clinician's side).
 * Returns { where } for her prompt (her point of view) and { whereHer } for Vidu (third person).
 */
function placeOf(o) {
  const b = o.box;
  const x = (b.xmin + b.xmax) / 2;
  const [hers, theirs] =
    x < 200 ? ['far to your right', 'far left'] : x < 400 ? ['to your right', 'left'] : x <= 600 ? ['in front of you', 'middle'] : x <= 800 ? ['to your left', 'right'] : ['far to your left', 'far right'];
  const depth = b.ymax >= 960 ? 'at the front edge of the table, nearest the clinician' : b.ymax <= 920 ? 'close to you, within easy reach' : 'in the middle of the table';
  const rel = o.relation ? `, ${o.relation}` : '';
  const seen = theirs === 'middle' ? 'in the middle' : `on their ${theirs}`;
  // for Vidu's motion text: which side of her it is on (her left hand reaches across her body for her right
  // side), and what it lies on or under ("lying on the clipboard": she lifts it off the clipboard)
  const side = x < 200 ? 'far right' : x < 400 ? 'right' : x <= 600 ? 'front' : x <= 800 ? 'left' : 'far left';
  const on = /\b(?:lying|resting|sitting|standing|placed)?\s*on (?:top of )?(the [a-z ]+?)(?=$|,| and | next| beside| near| by)/.exec(o.relation ?? '')?.[1] ?? null;
  const under = /\b(?:under|underneath|beneath)(?: the edge of)? (the [a-z ]+?)(?=$|,| and | next| beside| near| by)/.exec(o.relation ?? '')?.[1] ?? null;
  return {
    where: `on the table ${hers}, ${depth}${rel} (the clinician sees it ${seen})`,
    whereHer: `${hers.replace(/\byour\b/g, 'her').replace(/\byou\b/g, 'her')}, ${depth.replace(/\byou\b/g, 'her')}${rel}`,
    side,
    on,
    under,
  };
}

/** A picture's pixels (for finding the card's face), at most 1600 px wide. */
function imagePixels(img) {
  const scale = Math.min(1, 1600 / img.naturalWidth);
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return ctx.getImageData(0, 0, c.width, c.height);
}

/** The object cut out of the picture with a little margin, at most 512 px, as a JPEG data URI. */
function cropObject(img, box) {
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const pad = 0.08;
  const w = ((box.xmax - box.xmin) / 1000) * W;
  const h0 = ((box.ymax - box.ymin) / 1000) * H;
  const x = Math.max(0, (box.xmin / 1000) * W - w * pad);
  const y = Math.max(0, (box.ymin / 1000) * H - h0 * pad);
  const cw = Math.min(W - x, w * (1 + 2 * pad));
  const ch = Math.min(H - y, h0 * (1 + 2 * pad));
  const scale = Math.min(1, 512 / Math.max(cw, ch));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(cw * scale));
  c.height = Math.max(1, Math.round(ch * scale));
  c.getContext('2d').drawImage(img, x, y, cw, ch, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.9);
}

/** In Vidu mode, the objects on the patient's table she can pick up (for the prompt and handle_object), or null. */
function sessionScene() {
  if (state.session.avatarMode !== 'vidu') return null;
  const objects = (rt.viduScenes?.[currentProfile().id]?.objects ?? []).filter((o) => o.pickable !== false && o.enabled !== false && o.role !== 'card');
  return objects.length ? objects.map((o) => ({ name: o.name, description: o.description, where: placeOf(o).where })) : null;
}

function loadAliyunRtc() {
  if (window.AliRtcEngine?.getInstance) return Promise.resolve();
  rt.aliyunSdk ??= new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = ALIYUN_RTC_SDK;
    tag.onload = () => (window.AliRtcEngine?.getInstance ? resolve() : reject(new Error('The Aliyun RTC SDK loaded but did not start.')));
    tag.onerror = () => {
      rt.aliyunSdk = null;
      reject(new Error('Could not load the Aliyun RTC SDK that shows the Vidu character (g.alicdn.com). Check the internet connection.'));
    };
    document.head.append(tag);
  });
  return rt.aliyunSdk;
}

function avatarProviderName() {
  return (rt.heygen?.provider ?? rt.sessionAvatarMode) === 'vidu' ? 'Vidu character' : 'HeyGen avatar';
}

async function startVidu() {
  const s = state.session;
  const p = currentProfile();
  if (!rt.config?.vidu) throw new Error('Vidu is not set up: add VIDU_API_KEY to .env (create a key at platform.vidu.com/api-keys), then start again.');
  viduImageFor(p);
  const image = rt.viduImages?.[p.id] ?? null;
  const reference = !image && VIDU_REFERENCE[p.id] ? p.id : null;
  if (!image && !reference) throw new Error(`Choose an image of ${p.name} in the Avatar tab: Vidu brings one image of the patient to life.`);
  if (image && !rt.viduScenes?.[p.id]) {
    setConn('Finding the objects on the table…');
    await ensureViduScene(p); // her instructions and her pick-up action are built from them
  }
  if (reference) await loadReferenceScene(p.id);
  setConn('Loading the video player…');
  await loadAliyunRtc(); // before the session exists, so a missing SDK costs nothing
  const support = await window.AliRtcEngine.isSupported().catch(() => ({ support: false }));
  if (!support?.support) throw new Error('This browser cannot play the Vidu character (Aliyun RTC is not supported). Use Chrome or Edge.');
  setConn('Starting the Vidu character…');
  const res = await fetch('/api/vidu/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image,
      reference,
      model: s.vidu.model,
      startDelayMs: s.vidu.startDelayMs,
      sendStudentText: s.vidu.sendStudentWords === true,
      sendCodes: s.vidu.sendCodes,
      actions: s.vidu.matchActions === true,
      objectMode: s.vidu.objectMode === 'reference' ? 'reference' : 'motion',
      stagedMotion: s.vidu.stagedMotion === true,
      tiredVoice: s.vidu.tiredVoice ?? 1.5,
      motor: p.motor ?? { hand: 'left' },
      objects: (rt.viduScenes?.[p.id]?.objects ?? []).filter((o) => (o.pickable !== false || o.role === 'card') && o.enabled !== false).map((o) => {
        const pl = placeOf(o);
        return { name: o.name, description: o.description, where: pl.whereHer, side: pl.side, on: pl.on, under: pl.under, crop: o.crop, ...(o.role ? { role: o.role } : {}) };
      }),
      pacing: p.pacing ?? null,
    }),
  });
  const info = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(info.error || `Vidu: HTTP ${res.status}`);
  const h = { provider: 'vidu', id: info.id, info, video: false, engine: null };
  rt.heygen = h;
  evidence.event('vidu_session', { liveId: info.sessionId, model: s.vidu.model, rtc: info.provider, image: image ? 'uploaded' : 'reference photo' });
  const engine = window.AliRtcEngine.getInstance();
  h.engine = engine;
  const on = (name, cb) => engine.on(name, (...args) => rt.heygen === h && cb(...args));
  on('videoSubscribeStateChanged', (userId, _old, state3) => {
    if (state3 !== 3) return;
    h.remoteUser = userId;
    engine.setRemoteViewConfig(els.avatarVideo, userId, 1);
    els.avatarVideo.muted = false; // the SDK may carry the voice on this element
    els.avatarVideo.onresize = applyFraming;
    els.avatarVideo.play().catch((err) => err.name === 'NotAllowedError' && notice('Click the page once to let the Vidu character play.', 'warn'));
    h.video = true;
    evidence.event('vidu_video', { publisher: String(userId).slice(0, 40), audioOnVideo: els.avatarVideo.srcObject?.getAudioTracks?.().length ?? 0 });
    applyAvatarMode();
    applyTremorSetting();
  });
  on('remoteUserOffLineNotify', (userId) => {
    if (userId !== h.remoteUser) return;
    h.video = false;
    applyAvatarMode();
    applyTremorSetting();
  });
  on('bye', () => onLiveAvatarEvent({ type: 'session.disconnected', reason: 'rtc' }));
  on('authInfoExpired', () => onLiveAvatarEvent({ type: 'session.disconnected', reason: 'rtc credentials expired' }));
  await engine.setChannelProfile('communication');
  await engine.setAudioOnlyMode(false);
  await engine.setDefaultSubscribeAllRemoteAudioStreams(true);
  await engine.setDefaultSubscribeAllRemoteVideoStreams(true);
  await engine.joinChannel(info.rtc.token, info.rtc.userId);
}

/**
 * The hand tremor drawn over the Vidu video (hand-tremor.js): on while a Vidu character is showing and the
 * setting is on; its canvas copies the video's framing so it sits exactly on top.
 */
function applyTremorSetting() {
  applyTableCard();
  const g = state.session.vidu;
  const want = rt.heygen?.provider === 'vidu' && rt.heygen.video && g.tremor !== false;
  if (!want) {
    rt.tremor?.stop();
    rt.tremor = null;
    els.avatarTremor.hidden = true;
    return;
  }
  const hand = currentProfile().motor?.hand ?? 'left';
  if (!rt.tremor) {
    // her left hand is on the picture's right
    rt.tremor = new HandTremor({ video: els.avatarVideo, canvas: els.avatarTremor, side: hand === 'left' ? 'right' : 'left', strength: g.tremorStrength ?? 1.5, log: (m) => evidence.event('tremor', { note: m }) });
    rt.tremor.start();
  }
  rt.tremor.strength = g.tremorStrength ?? 1.5;
  for (const k of ['objectFit', 'objectPosition', 'transformOrigin', 'transform']) els.avatarTremor.style[k] = els.avatarVideo.style[k];
}

/** The naming task's picture card among the objects on her table (Vidu), or null. */
function tableCardObject() {
  if (state.session.avatarMode !== 'vidu') return null;
  return (rt.viduScenes?.[currentProfile().id]?.objects ?? []).find((o) => o.role === 'card' && o.face && o.enabled !== false) ?? null;
}

/** Items go on the card on her table: a Vidu character is showing, and its photo has a picture card. */
function cardMode() {
  return Boolean(rt.heygen?.provider === 'vidu' && rt.heygen.video && rt.tableCard?.face);
}

/** The picture-card layer over the Vidu video (table-card.js), with the video's framing. */
function applyTableCard() {
  const card = rt.heygen?.provider === 'vidu' && rt.heygen.video ? tableCardObject() : null;
  if (!card) {
    rt.tableCard?.stop();
    Object.assign(rt, { tableCard: null, cardLook: null, cardQ: null, cardHeld: false, cardAwayMs: 0, cardBackMs: 0 });
    clearInterval(rt.tableWatch);
    rt.tableWatch = null;
    els.avatarCard.hidden = true;
    return;
  }
  if (!rt.tableCard) {
    rt.tableCard = new TableCard({ video: els.avatarVideo, canvas: els.avatarCard });
    rt.tableCard.setHead(rt.viduScenes?.[currentProfile().id]?.head); // the default photo marks her head
  }
  rt.tableCard.setFace(card.face);
  for (const k of ['objectFit', 'objectPosition', 'transformOrigin', 'transform']) els.avatarCard.style[k] = els.avatarVideo.style[k];
}

async function stopVidu(h) {
  applyTremorSetting();
  fetch('/api/vidu/session/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: h.id }) }).catch(() => {});
  for (const method of ['leaveChannel', 'destroy']) {
    try {
      await h.engine?.[method]?.();
    } catch {}
  }
  els.avatarVideo.srcObject = null;
  els.avatarVideo.muted = true;
}

/** The objects found on the table in the patient's picture: she can handle these (and only these). */
function renderViduTable(p) {
  const scene = rt.viduScenes?.[p.id];
  if (!rt.viduImages?.[p.id]) {
    if (!scene?.reference) return note('Upload a picture of the patient at a table to give her objects she can pick up.');
    // the default photo: its objects come with it (assets/maria-reference)
    return h(
      'div',
      { class: 'field' },
      h('span', { class: 'label' }, 'On the table in the default photo: she can pick up, hold, hand over or point to these. Anything else, she asks where it is.'),
      ...scene.objects.map((o) => h('div', { style: 'margin:4px 0' }, h('b', {}, o.name), ` · ${o.description}`, o.role === 'card' ? h('small', { style: 'color:var(--muted)' }, ' (the naming task: each picture appears on it, and she leans in to look at it)') : null)),
    );
  }
  if (!scene && !rt.viduSceneFinding?.[p.id] && !/Could not/.test(rt.viduSceneStatus ?? '')) queueMicrotask(() => ensureViduScene(p));
  const rows = (scene?.objects ?? []).map((o) =>
    h(
      'label',
      { style: 'display:flex;gap:8px;align-items:center;margin:4px 0' },
      h('input', {
        type: 'checkbox',
        checked: o.pickable !== false && o.enabled !== false,
        disabled: o.pickable === false,
        onchange: (e) => {
          o.enabled = e.target.checked;
          blobStore.put(`vidu-scene:${p.id}`, scene);
          markSetupDirty();
        },
      }),
      h('img', { src: o.crop, alt: o.name, style: 'width:44px;height:44px;object-fit:contain;border-radius:6px;background:#0b1220' }),
      h('span', { style: 'flex:1;min-width:0' }, h('b', {}, o.name), ` · ${o.description}${o.role === 'card' ? ' (the naming task’s picture card)' : o.pickable === false ? ' (too big to pick up)' : ''}`, h('br'), h('small', { style: 'color:var(--muted)' }, placeOf(o).where.replace(/^on the table /, 'her view: '))),
    ),
  );
  return h(
    'div',
    { class: 'field' },
    h('span', { class: 'label' }, 'On the table: she can pick up, hold, hand over or point to these. Anything else, she asks where it is.'),
    rt.viduSceneStatus ? note(rt.viduSceneStatus, /Could not/.test(rt.viduSceneStatus) ? 'warn' : '') : null,
    ...rows,
    !rows.length && !rt.viduSceneStatus ? note('No objects found yet.') : null,
    h('div', { class: 'row' }, button(rows.length ? 'Find the objects again' : 'Find the objects on the table', () => findViduScene(p), { disabled: Boolean(rt.viduSceneStatus && !/Could not/.test(rt.viduSceneStatus)) })),
  );
}

function renderViduGroup() {
  const s = state.session;
  const p = currentProfile();
  const src = viduImageFor(p);
  const stored = Boolean(rt.viduImages?.[p.id]);
  const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) setViduImage(p, file).catch((err) => notice(`Could not use that image: ${err.message}`, 'warn'));
  });
  const v = s.vidu;
  const set = (key, renderPanel = false) => (val) => {
    v[key] = val;
    save();
    markSetupDirty();
    if (renderPanel) renderAvatarPanel();
  };
  return group(
    'Vidu S2',
    rt.config?.vidu ? null : note('Add VIDU_API_KEY to .env (create a key at platform.vidu.com/api-keys; for a China account also set VIDU_HOST=api.vidu.cn). No restart is needed; reload this page.', 'warn'),
    src ? h('img', { src, alt: `${p.name}: the image Vidu animates`, style: 'width:100%;max-height:240px;object-fit:contain;border-radius:8px;background:#0b1220' }) : note(`No image yet: choose one of ${p.name} below.`, 'warn'),
    note(stored ? `${p.name}'s image, stored in this browser.` : src ? `${p.name}'s reference photo (assets/maria-reference).` : ''),
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Use another image (one person, the whole scene you want, e.g. seated at a table; only faces you have the right to use)'), fileInput),
    stored && VIDU_REFERENCE[p.id] ? h('div', { class: 'row' }, button(`Use ${p.name}'s reference photo again`, () => clearViduImage(p))) : null,
    renderViduTable(p),
    select({ label: 'Model', options: [['vidu-s2', 'Vidu S2 (latest, beta; needed for object pictures)'], ['vidu-s1', 'Vidu S1 (stable)']], value: v.model, onChange: set('model') }),
    select({
      label: 'When she picks something up',
      options: [
        ['motion', 'She reaches for the real object herself: slowly, left hand, elbow on the table (recommended)'],
        ['reference', 'Give Vidu a picture of the object (not recommended: Vidu draws an extra copy of it)'],
      ],
      value: v.objectMode === 'reference' ? 'reference' : 'motion',
      onChange: set('objectMode'),
    }),
    check({ label: 'Reach in three slow steps: toward it, a pause, then grasp and lift (experimental: not yet checked on Vidu)', checked: v.stagedMotion === true, onChange: set('stagedMotion') }),
    check({ label: "Draw a tremor on her hand while it moves or holds something (Vidu can't render one)", checked: v.tremor !== false, onChange: (x) => { set('tremor')(x); applyTremorSetting(); } }),
    range({ label: 'Tremor size', min: 0.25, max: 3, step: 0.25, value: v.tremorStrength ?? 1.5, format: (x) => `${x.toFixed(2)}×`, onInput: (x) => { set('tremorStrength')(x); applyTremorSetting(); } }),
    range({
      label: 'Tired voice: slower, lower, softer, less crisp (applied before Vidu; takes effect at the next Start session)',
      min: 0,
      max: 2,
      step: 0.5,
      value: v.tiredVoice ?? 1.5,
      format: (x) => (x === 0 ? 'off' : `${x.toFixed(1)}× (${Math.round((1 - 0.07 * x) * 100)}% speed, −${(6 * x).toFixed(0)} dB crispness)`),
      onInput: set('tiredVoice'),
    }),
    check({ label: "Send the patient's 0–9 emotion and motion codes to Vidu as instructions (\"sad face, eyes glistening\")", checked: v.sendCodes !== false, onChange: set('sendCodes') }),
    check({ label: "Also send the student's own words to Vidu as motion prompts (off: she only acts on objects she really handles; on, Vidu may invent actions)", checked: v.sendStudentWords === true, onChange: set('sendStudentWords') }),
    check({ label: "Let Vidu match its own action library to what is said (may invent actions)", checked: v.matchActions === true, onChange: set('matchActions') }),
    range({ label: 'The character starts speaking after (Vidu sends no speaking events, so the mic gate uses this)', min: 0, max: 3000, step: 100, value: v.startDelayMs ?? 1000, format: (x) => `${(x / 1000).toFixed(1)} s`, onInput: set('startDelayMs') }),
    h(
      'div',
      { class: 'grid-2' },
      range({ label: 'Video zoom', min: 0.7, max: 1.8, step: 0.05, value: v.zoom ?? 1, format: (x) => `${x.toFixed(2)}×`, onInput: (x) => ((v.zoom = x), save(), applyFraming()) }),
      range({ label: 'Video vertical offset', min: -30, max: 30, step: 1, value: v.offsetY ?? 0, format: (x) => `${x}%`, onInput: (x) => ((v.offsetY = x), save(), applyFraming()) }),
    ),
    check({ label: 'Check what the character says: transcribe its voice after each reply and compare it with the transcript', checked: s.heygen.checkSpeech !== false, onChange: (x) => ((s.heygen.checkSpeech = x), save()) }),
    note("Cost: 1 Vidu credit per second while the character is live (a session needs at least 45 credits to start). Aphasia behaviour comes from the patient's profile (Patient tab). Use wired headphones or keep Session → Close the mic while the patient talks on."),
  );
}

// ---- what the avatar actually said: record its voice per reply, transcribe it, compare with Gemini's transcript

function startSpeechCheck() {
  // HeyGen plays its voice on its own <audio>; Vidu's RTC SDK may put it on the video element
  const el = document.querySelector('audio[data-heygen]') ?? (rt.heygen?.provider === 'vidu' ? els.avatarVideo : null);
  const tracks = el?.srcObject?.getAudioTracks?.() ?? [];
  if (!state.session.heygen.checkSpeech || !tracks.length) return;
  if (rt.speechRec) stopSpeechCheck(0); // a reply that never reported its end
  const turn = rt.patientTurn ?? rt.lastPatientTurn;
  if (turn) turn.heardQuestion ??= rt.learnerTurn?.text?.trim() ?? null;
  try {
    const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: 'audio/webm;codecs=opus' });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => checkSpeech(turn, chunks).catch((err) => evidence.event('avatar_speech_check_failed', { message: err.message }));
    rec.start(250);
    rt.speechRec = rec;
  } catch {}
}

function stopSpeechCheck(tailMs = 600) {
  const rec = rt.speechRec;
  rt.speechRec = null;
  if (rec && rec.state !== 'inactive') setTimeout(() => rec.stop(), tailMs); // the last syllables are still playing
}

async function checkSpeech(turn, chunks) {
  if (!turn || !chunks.length) return;
  const blob = new Blob(chunks, { type: 'audio/webm' });
  const buf = await new OfflineAudioContext(1, 16000, 16000).decodeAudioData(await blob.arrayBuffer());
  const len = Math.max(1, Math.ceil(buf.duration * 16000));
  const off = new OfflineAudioContext(1, len, 16000);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  const f = (await off.startRendering()).getChannelData(0);
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, f[i] * 32767));
  const wav = pcmToWav(pcm, 16000);
  const out = await transcribeWav(wav);
  turn.avatarSaid = [turn.avatarSaid, out.text].filter(Boolean).join(' ');
  turn.avatarMatch = transcriptRecall(turn.text, turn.avatarSaid);
  const check = { turn: turn.idx ?? null, transcript: turn.text.trim(), avatarSaid: turn.avatarSaid, match: +turn.avatarMatch.toFixed(2), seconds: +buf.duration.toFixed(1), heard: turn.heardQuestion ?? null };
  evidence.event('avatar_speech_check', check);
  updateBubble(turn);
  // also in the server's log, so a mismatch can be traced without exporting anything
  fetch('/api/diag', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'avatar_speech_check', ...check, voice: currentProfile().voice, avatar: heygenAvatarFor(currentProfile()) }) }).catch(() => {});
}

async function loadHeygenAvatars() {
  rt.heygenAvatars = { loading: true };
  renderAvatarPanel();
  try {
    const res = await fetch('/api/liveavatar/avatars');
    const data = await res.json();
    rt.heygenAvatars = res.ok ? data : { error: data.error || `HTTP ${res.status}` };
  } catch (err) {
    rt.heygenAvatars = { error: err.message };
  }
  renderAvatarPanel();
  applyAvatarMode();
}

/** A HeyGen photo avatar for the current patient: from a reference photo kept on the server, or an uploaded one. */
async function createHeygenPhotoAvatar(source) {
  const p = currentProfile();
  rt.heygenCreating = `Creating ${p.name}'s photo avatar…`;
  renderAvatarPanel();
  try {
    const res = await fetch('/api/liveavatar/image-avatar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...source, name: `${p.name} · VOICE Live Lab`, resolution: 1080 }) });
    const avatar = await res.json();
    if (!res.ok) throw new Error(avatar.error || `HTTP ${res.status}`);
    p.heygenAvatarId = avatar.id;
    save();
    evidence.event('liveavatar_avatar_created', { id: avatar.id, status: avatar.status });
    // training takes a while; poll until it is ready
    for (let i = 0; i < 90; i++) {
      rt.heygenCreating = `${p.name}'s photo avatar: ${String(avatar.status ?? 'training').toLowerCase()}…`;
      renderAvatarPanel();
      const st = await fetch(`/api/liveavatar/avatar?id=${encodeURIComponent(avatar.id)}`).then((r) => r.json());
      if (st.status === 'ACTIVE' || st.status === 'FAILED') {
        rt.heygenCreating = st.status === 'ACTIVE' ? null : `Training failed: ${st.error ?? 'unknown error'}`;
        break;
      }
      avatar.status = st.status;
      await new Promise((r) => setTimeout(r, 10_000));
    }
  } catch (err) {
    rt.heygenCreating = `Could not create the avatar: ${err.message}`;
  }
  loadHeygenAvatars();
}

// ---- broken Gemini audio: a reply whose voice is not its transcript -----------------------
// Gemini 3.8 Live occasionally sends (a) a steady "aaah" (DroneDetector), (b) the first word and
// then seconds of near-silence, or (c) a transcript with no audio at all. The reply is stopped,
// marked, and Gemini is asked once to say it again.

/** Per-reply audio bookkeeping; returns true when the rest of this reply should be dropped. */
function audioCheck(turn, data, rate) {
  if (!turn) return false;
  if (turn.audioFailed) return true;
  if (turn !== rt.audioWatchTurn) {
    rt.audioWatchTurn = turn;
    rt.silence = new SilenceDetector({ sampleRate: rate });
    turn.audioSamples = 0;
    turn.audioRate = rate;
  }
  const bytes = base64ToBytes(data);
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  turn.audioSamples += pcm.length;
  (turn.pcm ??= []).push(pcm);
  if (rt.silence.push(pcm)) {
    audioFailed(turn, 'silence');
    return true;
  }
  return false;
}

/** Stop a reply whose audio broke, and (once per question) ask Gemini to say it again. */
function audioFailed(turn, kind) {
  if (!turn || turn.audioFailed) return;
  turn.audioFailed = kind;
  rt.droneTurn = turn;
  rt.player?.flush();
  rt.lipsync?.clear();
  rt.live?.sendRelay({ liveAvatarCommand: 'interrupt' });
  evidence.event('audio_failed', { turn: turn.idx ?? null, kind, transcript: turn.text.trim() });
  updateBubble(turn);
  const why = { drone: 'a steady “aaah” sound', hiss: 'a hiss lasting over 6 seconds', silence: 'silence', no_audio: 'no sound' }[kind] ?? kind;
  const learner = rt.learnerTurn ?? null;
  if (rt.repeatAskedFor === learner) {
    turn.repeatAsked = false; // asked once already for this question; a second ask tends to fail the same way
    updateBubble(turn);
    sys(`Gemini sent ${why} instead of speech again. Please ask again.`);
    return;
  }
  rt.repeatAskedFor = learner;
  rt.repeatPending = true;
  sys(`Gemini sent ${why} instead of speech, so that reply was stopped; asking the patient to say it again.`);
  if (rt.turnDone || !rt.patientTurn) askRepeat();
}

/** /api/transcribe with a 20 s limit and one retry (the transcription model is sometimes slow). */
async function transcribeWav(wav) {
  const body = JSON.stringify({ audio: bytesToBase64(wav) });
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const res = await fetch('/api/transcribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: ctl.signal });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
      return out;
    } catch (err) {
      last = err.name === 'AbortError' ? new Error('transcription took over 20 s') : err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
}

async function transcribeReply(turn) {
  const chunks = turn.pcm ?? [];
  delete turn.pcm;
  const all = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  try {
    const out = await transcribeWav(pcmToWav(all, turn.audioRate ?? 24000));
    if (!out.text) throw new Error('empty');
    turn.text = out.text.replace(/\[pause\]/gi, '...').trim();
    turn.textSource = 'transcribed by the app (Gemini sent none)';
    evidence.event('transcript_from_audio', { turn: turn.idx ?? null, text: turn.text });
    evidence.changed();
    updateBubble(turn);
  } catch (err) {
    evidence.event('transcript_from_audio_failed', { turn: turn.idx ?? null, message: err.message });
  }
}

function askRepeat() {
  if (!rt.repeatPending || !rt.live) return;
  rt.repeatPending = false;
  evidence.event('repeat_requested');
  rt.live.sendContext('[Stage direction] The clinician did not hear your last reply (an audio problem). Say the same reply again now, the same way.', true);
}

/** Long hisses in a reply are shortened to 1.2 s (see HissTrimmer); returns the base64 audio to play, or null. */
function trimHiss(turn, data, rate) {
  if (turn !== rt.hissTurn) {
    rt.hissTurn = turn;
    rt.hissTrimmer = new HissTrimmer({ sampleRate: rate });
  }
  const bytes = base64ToBytes(data);
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const out = rt.hissTrimmer.push(pcm);
  if (out.length === pcm.length) return data;
  if (rt.hissTrimmer.droppedSamples && turn && !turn.hissTrimmed) {
    turn.hissTrimmed = true;
    evidence.event('hiss_trimmed', { turn: turn?.idx ?? null });
  }
  return out.length ? bytesToBase64(new Uint8Array(out.buffer, out.byteOffset, out.byteLength)) : null;
}

/** Drops a reply once it has become a steady tone instead of speech (see DroneDetector). */
function droneCheck(turn, data, rate) {
  if (!turn) return false;
  if (turn === rt.droneTurn) return true;
  if (turn !== rt.droneWatchTurn) {
    rt.droneWatchTurn = turn;
    rt.drone = new DroneDetector({ sampleRate: rate, hissSeconds: Infinity }); // long hisses are trimmed (trimHiss), not cut
  }
  const bytes = base64ToBytes(data);
  if (!rt.drone.push(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1))) return false;
  evidence.event('drone_cut', { turn: turn.idx ?? null, sound: rt.drone.kind });
  audioFailed(turn, rt.drone.kind === 'hiss' ? 'hiss' : 'drone');
  return true;
}

// ---- Turns ----------------------------------------------------------------

/** A learner turn ends: keep how fast the student spoke in it (syllables per second of speech). */
function closeLearnerTurn(turn) {
  if (!turn || closedTurns.has(turn)) return;
  closedTurns.add(turn);
  const m = rt.paceCoach?.meter;
  if (!m) return;
  const syllables = m.total.syllables - rt.paceMark.syllables;
  const frames = m.total.speechFrames - rt.paceMark.speechFrames;
  rt.paceMark = { ...m.total };
  if (frames >= 50) turn.pace = { syllablesPerSecond: Math.round((syllables / (frames / 100)) * 100) / 100, speechSeconds: frames / 100 };
}

function ensureLearnerTurn(source) {
  if (rt.learnerTurn && !closedTurns.has(rt.learnerTurn)) return rt.learnerTurn;
  const turn = evidence.addTurn({ role: 'learner', source, text: '', startedAt: evidence.t() });
  bubbles.set(turn, addBubble(turn));
  rt.learnerTurn = turn;
  return turn;
}

function onLearnerText(text) {
  const turn = ensureLearnerTurn('speech');
  turn.text += text;
  turn.endedAt = evidence.t();
  updateBubble(turn);
}

function onPatientOutput() {
  if (rt.patientTurn) return rt.patientTurn;
  const now = evidence.t();
  const lt = rt.learnerTurn && !closedTurns.has(rt.learnerTurn) ? rt.learnerTurn : null;
  let base = lt?.speechEndAt ?? null;
  if (base == null && rt.lastVoiceAt && now - rt.lastVoiceAt < 15000) base = rt.lastVoiceAt;
  const turn = evidence.addTurn({
    role: 'patient',
    text: '',
    startedAt: now,
    latencyMs: base != null ? now - base : null,
    latencySource: rt.video ? 'first_output_transcription' : 'first_audio_chunk',
    emotionCode: rt.lastCodes?.emotionCode ?? null,
    motionCode: rt.lastCodes?.motionCode ?? null,
    interrupted: false,
  });
  rt.lastCodes = null;
  // object actions Gemini called just before this reply's first words belong to this reply
  const pending = rt.pendingObjectActions;
  rt.pendingObjectActions = null;
  if (pending && Date.now() - pending.at < 10000) turn.objectActions = pending.labels;
  else if (pending && rt.lastPatientTurn) {
    (rt.lastPatientTurn.objectActions ??= []).push(...pending.labels);
    updateBubble(rt.lastPatientTurn);
  }
  bubbles.set(turn, addBubble(turn));
  rt.patientTurn = turn;
  rt.turnDone = false;
  setReplying(true);
  setAwaiting(false);
  if (rt.video) onPatientSpeaking(true);
  return turn;
}

function onPatientText(text) {
  const turn = onPatientOutput();
  // transcript pieces sometimes arrive without the space between words ("Words...still")
  if (/[.,!?…]$/.test(turn.text) && /^[A-Za-z]/.test(text)) text = ` ${text}`;
  turn.text += text;
  updateBubble(turn);
  if (!rt.video && rt.lipsync) {
    rt.lipsync.addText(text);
    if (rt.player?.holding) rt.player.release('transcript');
  }
}

function closePatientTurn(interrupted) {
  const turn = rt.patientTurn;
  rt.lipsync?.endTurn();
  if (rt.player?.holding) rt.player.release('turn_complete');
  if (turn && !rt.video && !interrupted) rt.lipNoTranscript = !turn.text;
  if (turn && !interrupted && !rt.video && !turn.audioFailed && turn.text.trim().split(/\s+/).filter(Boolean).length >= 1 && (turn.audioSamples ?? 0) < (turn.audioRate ?? 24000) * 0.25) audioFailed(turn, 'no_audio');
  // Gemini sometimes speaks without sending a transcript: write one from its audio
  if (turn && !rt.video && !turn.audioFailed && !turn.text.trim() && (turn.audioSamples ?? 0) > (turn.audioRate ?? 24000) * 0.6) transcribeReply(turn);
  else if (turn) delete turn.pcm;
  if (turn) {
    turn.endedAt = evidence.t();
    turn.interrupted = interrupted;
    updateBubble(turn);
    rt.lastPatientTurn = turn;
    evidence.changed();
  }
  rt.patientTurn = null;
  // Close the learner turn this reply answered, but not one that started after
  // it (e.g. the learner typed or spoke again, which interrupted this reply).
  if (rt.learnerTurn && (!turn || rt.learnerTurn.startedAt <= turn.startedAt)) closeLearnerTurn(rt.learnerTurn);
  rt.turnDone = true;
  setReplying(false);
  if (rt.repeatPending) setTimeout(askRepeat, 300);
  setAwaiting(false);
  if (rt.video && rt.patientSpeaking) onPatientSpeaking(false);
  if (!rt.patientSpeaking) avatar.releaseEmotion();
}

function closeTurns() {
  if (rt.patientTurn) closePatientTurn(false);
  if (rt.learnerTurn) closeLearnerTurn(rt.learnerTurn);
  rt.learnerTurn = null;
}

function onInterrupted() {
  rt.player?.flush();
  rt.lipsync?.clear();
  rt.video?.flush();
  rt.pendingMotion = null;
  evidence.event('interrupted', { turn: rt.patientTurn?.idx ?? null });
  closePatientTurn(true);
}

function onPatientSpeaking(on) {
  rt.patientSpeaking = on;
  if (rt.heygen) evidence.event('mic_gate', { open: micOpen() });
  regateMic();
  const turn = rt.patientTurn ?? rt.lastPatientTurn;
  if (on) {
    if (rt.learnerVoice) {
      rt.learnerVoice = false;
      avatar.setLearnerSpeaking(false);
    }
    if (turn && turn.playbackStartAt == null && evidence.active) turn.playbackStartAt = evidence.t();
    evidence.event('playback_start', { turn: turn?.idx ?? null });
    if (rt.pendingMotion) {
      avatar.playMotion(rt.pendingMotion.code, rt.pendingMotion.amplitude);
      rt.pendingMotion = null;
    }
  } else {
    if (turn && evidence.active) turn.playbackEndAt = evidence.t();
    evidence.event('playback_end', { turn: turn?.idx ?? null });
    if (rt.turnDone) avatar.releaseEmotion();
  }
  updatePatientState();
}

// ---- Tool calls: VOICE emotion / motion codes --------------------------------

const intCode = (v) => Math.min(9, Math.max(0, Math.round(Number(v)) || 0));

function onToolCall(toolCall) {
  setReplying(true);
  const responses = [];
  for (const fc of toolCall.functionCalls ?? []) {
    if (fc.name === 'handle_object') {
      // the patient handles an object on the table; the relay passes the same call to Vidu (vidu.js)
      const a = fc.args ?? {};
      const obj = findObject(sessionScene() ?? [], a.object);
      const known = Boolean(obj) && OBJECT_ACTIONS.includes(a.action);
      evidence.event('object_action', { object: obj?.name ?? a.object ?? null, action: a.action ?? null, known });
      // the old picture mode moves at once; in motion mode Vidu queues hand actions one after another (each with
      // its reset), so the shake starts when the bridge plays it ('object.motion', onLiveAvatarEvent)
      if (known && state.session.vidu?.objectMode === 'reference') rt.tremor?.action(a.action);
      if (known) {
        const label = a.action === 'take_one' ? `take a ${objectHandling(obj).contains ?? 'thing'} from the ${obj.name}` : `${String(a.action).replace('_', ' ')} the ${obj.name}`;
        // Gemini calls this as its reply starts, usually before the reply's first words create its bubble:
        // keep the label for that bubble rather than putting it under her previous reply
        if (rt.patientTurn) {
          (rt.patientTurn.objectActions ??= []).push(label);
          updateBubble(rt.patientTurn);
        } else (rt.pendingObjectActions ??= { at: Date.now(), labels: [] }).labels.push(label);
      }
      responses.push({ id: fc.id, name: fc.name, response: known ? { result: 'done' } : { error: `"${a.object}" is not on the table` } });
    } else if (fc.name === PATIENT_STATE_TOOL.name) {
      const a = fc.args ?? {};
      const intensity = Number.isFinite(Number(a.intensity)) ? Math.min(1, Math.max(0.1, Number(a.intensity))) : 0.7;
      applyCodes(intCode(a.emotionCode), intCode(a.motionCode), intensity);
      responses.push({ id: fc.id, name: fc.name, response: { result: 'ok' } });
    } else {
      evidence.event('unknown_tool', { name: fc.name });
      responses.push({ id: fc.id, name: fc.name, response: { error: `Unknown function ${fc.name}` } });
    }
  }
  if (responses.length) rt.live?.sendToolResponse(responses);
}

function applyCodes(emotionCode, motionCode, intensity) {
  avatar.setEmotion(emotionCode, 0.4 + 0.6 * intensity);
  if (motionCode > 0) {
    const amplitude = 0.6 + 0.4 * intensity;
    if (state.tuning.motion.trigger === 'audio' && !rt.patientSpeaking) rt.pendingMotion = { code: motionCode, amplitude };
    else avatar.playMotion(motionCode, amplitude);
  }
  const turn = rt.patientTurn;
  if (turn && turn.emotionCode == null) {
    turn.emotionCode = emotionCode;
    turn.motionCode = motionCode;
    updateBubble(turn);
  } else if (!turn) {
    rt.lastCodes = { emotionCode, motionCode };
  }
  showCodes(emotionCode, motionCode);
  evidence.event('patient_state', { emotionCode, motionCode, intensity, turn: turn?.idx ?? null });
}

function showCodes(e, m) {
  els.stageCodes.textContent = `emotion ${e} ${EMOTIONS[e]} · motion ${m} ${MOTIONS[m]}`;
}

// ===========================================================================
// Transcript

function clearTranscript() {
  els.transcript.replaceChildren();
}

function appendToTranscript(node) {
  const tr = els.transcript;
  tr.querySelector('.empty')?.remove();
  const atBottom = tr.scrollHeight - tr.scrollTop - tr.clientHeight < 48;
  tr.append(node);
  if (atBottom) tr.scrollTop = tr.scrollHeight;
}

function addBubble(turn) {
  const meta = h('div', { class: 'meta' });
  const text = h('div', { class: 'text' });
  const node = h('div', { class: `msg ${turn.role}` }, meta, text);
  node._meta = meta;
  node._text = text;
  appendToTranscript(node);
  renderBubble(node, turn);
  return node;
}

function updateBubble(turn) {
  const node = bubbles.get(turn);
  if (!node) return;
  renderBubble(node, turn);
  const tr = els.transcript;
  if (tr.scrollHeight - tr.scrollTop - tr.clientHeight < 120) tr.scrollTop = tr.scrollHeight;
}

function renderBubble(node, turn) {
  const who = turn.role === 'learner' ? (turn.source === 'typed' ? 'You (typed)' : 'You') : evidence.session?.profile?.name ?? 'Patient';
  const bits = [who, fmt(turn.startedAt)];
  if (turn.role === 'patient' && Number.isFinite(turn.latencyMs) && !studentMode) bits.push(`${(turn.latencyMs / 1000).toFixed(2)} s to respond`);
  if (turn.role === 'patient' && turn.emotionCode != null && !studentMode) bits.push(`E${turn.emotionCode} · M${turn.motionCode}`);
  node._meta.textContent = bits.join(' · ');
  node._text.textContent = turn.text.trim() || '…';
  node.classList.toggle('interrupted', Boolean(turn.interrupted));
  if (turn.textSource) {
    node._src ??= node.appendChild(h('div', { class: 'check' }));
    node._src.textContent = `Transcript ${turn.textSource}.`;
  }
  if (turn.objectActions?.length) {
    node._obj ??= node.appendChild(h('div', { class: 'check' }));
    node._obj.textContent = `Action: ${turn.objectActions.join(', then ')}.`;
  }
  if (turn.disclaimerRemoved) {
    node._disc ??= node.appendChild(h('div', { class: 'check' }));
    node._disc.textContent = "Gemini's own medical disclaimer was cut from the end of this reply.";
  }
  if (turn.audioFailed) {
    node._fail ??= node.appendChild(h('div', { class: 'check bad' }));
    node._fail.textContent = `Audio failed (${{ drone: 'steady “aaah”', hiss: 'hiss over 6 s', silence: 'went silent', no_audio: 'no sound' }[turn.audioFailed] ?? turn.audioFailed}); ${turn.repeatAsked === false ? 'it failed twice in a row, so please ask again.' : 'the patient was asked to repeat.'}`;
  }
  if (turn.avatarSaid != null) {
    node._check ??= node.appendChild(h('div', { class: 'check' }));
    node._check.textContent = `Avatar said: “${turn.avatarSaid || '(nothing)'}” · ${Math.round(turn.avatarMatch * 100)}% of the transcript's words`;
    node._check.classList.toggle('bad', turn.avatarMatch < 0.8);
  }
}

function sys(text) {
  appendToTranscript(h('div', { class: 'sys' }, text));
}

// ===========================================================================
// Microphone, push-to-talk, typed input, camera

function onMicLevel(rms) {
  els.micMeter.style.width = `${Math.min(100, rms * 420).toFixed(0)}%`;
  if (!rt.active) return;
  const now = evidence.t();
  if (rt.mic?.forwarding && rms > VOICE_THRESHOLD && !rt.patientSpeaking) {
    if (!rt.learnerVoice) {
      rt.learnerVoice = true;
      rt.voiceStartAt = now;
      if (rt.heygen) rt.live?.sendRelay({ liveAvatarCommand: 'listen' });
      avatar.setLearnerSpeaking(true);
      updatePatientState();
    }
    rt.lastVoiceAt = now;
  } else if (rt.learnerVoice && now - rt.lastVoiceAt > 400) {
    rt.learnerVoice = false;
    avatar.setLearnerSpeaking(false);
    if (rt.learnerTurn && !closedTurns.has(rt.learnerTurn)) rt.learnerTurn.speechEndAt = rt.lastVoiceAt;
    if (rt.sessionVad === 'auto' && !rt.patientTurn && rt.lastVoiceAt - rt.voiceStartAt > 300) setAwaiting(true);
    else updatePatientState();
  }
}

// ---- Real-time feedback for the student (speech-rate.js, face-coach.js) --------------------------------------

/** Every 40 ms of mic audio: measure the student's pace (not while the patient talks) and prompt if too fast. */
function onMicPcm(pcm) {
  if (!rt.active || !rt.paceCoach) return;
  const learnerSpeaking = !rt.patientSpeaking && Boolean(rt.mic?.forwarding || rt.pttDown);
  const p = rt.paceCoach.push(pcm, { learnerSpeaking });
  if (p) coachPrompt('pace', 'Try speaking a little more slowly.', { rate: Math.round(p.rate * 100) / 100, threshold: rt.paceCoach.threshold });
}

/** A short prompt on the stage for the student; one at a time, logged in the evidence. */
function coachPrompt(kind, text, data = {}) {
  const now = performance.now();
  if (now - (rt.coachShownAt ?? -1e9) < 6000) return;
  rt.coachShownAt = now;
  evidence.event('coach_prompt', { kind, text, ...data });
  embedPost('feedback_prompt', { kind, text, ...data });
  els.coachToast.dataset.tone = data.tone ?? 'tip';
  els.coachToast.textContent = text;
  els.coachToast.hidden = false;
  clearTimeout(rt.coachTimer);
  rt.coachTimer = setTimeout(() => (els.coachToast.hidden = true), 4500);
}

/** The live expression label on the stage (Session tab → show it live). */
function showExpression(r) {
  if (!state.session.coach?.expressionLive) return (els.exprChip.hidden = true);
  els.exprChip.hidden = false;
  if (r.learning) {
    els.exprChip.dataset.expression = '';
    els.exprChip.textContent = 'Expression: learning your resting face…';
    return;
  }
  els.exprChip.dataset.expression = r.emotion ?? '';
  els.exprChip.textContent = r.emotion ? `Expression: ${EXPRESSIONS[r.emotion].label.toLowerCase()}` : 'Expression: face not in view';
  els.exprChip.title = r.emotion ? `An estimate from facial movements (${Math.round(r.confidence * 100)}%), not of what is felt` : '';
}

function startFaceCoach() {
  rt.expressionSummary = null;
  rt.movementSummary = null;
  if (!rt.recCamera) return;
  const coach = state.session.coach ?? {};
  const kind = !coach.face ? null : FACE_RULES[coach.faceKind] ? coach.faceKind : 'smile';
  // the expression estimate (face-emotion.js) runs on the same face tracking, frame by frame
  const est = coach.expression ? new EmotionEstimator() : null;
  rt.expression = est;
  if (est) showExpression({ learning: true });
  // the student's movements (movement.js): head pose and hands, on the same camera frames
  const mv = coach.movement ? new MovementTracker() : null;
  rt.movement = mv;
  rt.movementState = null;
  if (mv) showMovement(null);
  const fc = new FaceCoach({
    kind,
    hands: Boolean(mv),
    onFrame: mv ? (frame) => onMovementFrame(mv, frame) : null,
    onPrompt: (p) => coachPrompt('face', p.text, { movement: p.kind, tone: p.tone, value: Math.round(p.value * 100) / 100, neutral: Math.round(p.base * 100) / 100 }),
    onMovement: (m) => evidence.event('face_movement', { movement: m.kind, value: Math.round(m.value * 100) / 100 }),
    onScores: est
      ? (scores, t) => {
          const r = est.push(scores, t);
          if (!r?.changed) return;
          const data = { expression: r.emotion, confidence: Math.round(r.confidence * 100) / 100 };
          evidence.event('expression', data);
          embedPost('expression', data);
          showExpression(r);
        }
      : undefined,
    log: (note) => evidence.event('face_tracking', { note }),
  });
  rt.faceCoach = fc;
  fc.start(rt.recCamera).catch((err) => {
    evidence.event('face_tracking_failed', { message: err.message });
    if (rt.faceCoach === fc) rt.faceCoach = null;
    if (rt.expression === est && est) {
      rt.expression = null;
      els.exprChip.hidden = true;
    }
    if (rt.movement === mv && mv) {
      rt.movement = null;
      els.moveChip.hidden = true;
    }
  });
}

/** One camera frame for the movement tracker: its movements and changes of posture go to the evidence and VOICE. */
function onMovementFrame(mv, frame) {
  const r = mv.push(frame);
  if (!r) return;
  for (const e of r.events) {
    const data = { movement: e.kind, ...(e.amplitude != null ? { amplitude: e.amplitude } : {}) };
    evidence.event('movement', data);
    embedPost('movement', data);
    // a gesture while a naming item is up may be a gestural cue: the task panel suggests logging it
    if ((e.kind === 'gesture' || e.kind === 'point') && rt.task.record && currentTask().kind === 'naming') suggestGesturalCue(e.kind);
  }
  const st = `${r.posture}/${r.lean}`;
  if (st !== rt.movementState) {
    rt.movementState = st;
    const data = { posture: r.posture, lean: r.lean };
    evidence.event('posture', data);
    embedPost('posture', data);
  }
  if (r.changed) showMovement(r);
}

/** The live movement label on the stage (if shown): a movement just made, else where the student is looking. */
function showMovement(r) {
  if (!state.session.coach?.movementLive) return (els.moveChip.hidden = true);
  els.moveChip.hidden = false;
  els.moveChip.dataset.kind = r?.label.kind ?? '';
  els.moveChip.textContent = r ? r.label.text : 'Movement: learning your usual position…';
}

/** The camera saw a gesture during a naming item: the Gestural cue is suggested (the student decides). */
function suggestGesturalCue(kind) {
  const r = rt.task.record;
  if (!r || r.cues.some((c) => c.type === 'gestural') || rt.task.gestureSeen?.itemId === r.itemId) return;
  rt.task.gestureSeen = { itemId: r.itemId, kind };
  evidence.event('cue_suggested', { cueType: 'gestural', seen: kind, itemId: r.itemId });
  if (state.tab === 'task') renderTaskPanel();
}

/** A gesture seen for the item on show, not yet logged as a cue: { kind } or null. */
function gesturalSuggestion() {
  const g = rt.task.gestureSeen;
  const r = rt.task.record;
  return g && r && g.itemId === r.itemId && !r.cues.some((c) => c.type === 'gestural') ? g : null;
}

function stopFaceCoach() {
  const fc = rt.faceCoach;
  rt.faceCoach = null;
  clearTimeout(rt.coachTimer);
  els.coachToast.hidden = true;
  els.exprChip.hidden = true;
  els.moveChip.hidden = true;
  const mv = rt.movement;
  rt.movement = null;
  if (mv) {
    const sum = mv.summary();
    rt.movementSummary = sum;
    evidence.movements = { ...movementInSessionTime(sum), note: MOVE_NOTE };
    evidence.event('movement_summary', { counts: sum.counts, seconds: sum.seconds });
    embedPost('movement_summary', { counts: sum.counts, seconds: sum.seconds, share: sum.share });
  }
  const est = rt.expression;
  rt.expression = null;
  if (est) {
    // the timeline in session time (ms, as the evidence events) and, for the recording, in performance time (s)
    const sum = est.summary();
    rt.expressionSummary = sum;
    const ms = (sec) => Math.max(0, Math.round(sec * 1000 - evidence.t0));
    evidence.expressions = { ...sum, segments: sum.segments.map((x) => ({ ...x, start: ms(x.start), end: ms(x.end) })), note: 'An estimate of facial expression from facial movements, not of what the student feels.' };
    evidence.event('expression_summary', { main: sum.main, trackedSeconds: sum.trackedSeconds, seconds: sum.seconds });
    embedPost('expression_summary', { main: sum.main, trackedSeconds: sum.trackedSeconds, seconds: sum.seconds });
  }
  if (!fc) return;
  const st = fc.stats;
  evidence.event('face_tracking_stopped', { faceVisible: st.faceVisible == null ? null : Math.round(st.faceVisible * 100) / 100, movements: st.movements, frames: st.frames });
  fc.stop();
}

function pttStart() {
  if (!rt.active || rt.sessionVad !== 'ptt' || rt.pttDown) return;
  rt.pttDown = true;
  els.pttBtn.classList.add('active');
  rt.live.activityStart();
  rt.mic?.setForwarding(true);
  avatar.setLearnerSpeaking(true);
  evidence.event('ptt_down');
  updateMicLabel();
  updatePatientState();
}

function pttEnd() {
  if (!rt.pttDown) return;
  rt.pttDown = false;
  els.pttBtn.classList.remove('active');
  rt.mic?.setForwarding(false);
  rt.live?.activityEnd();
  const t = evidence.t();
  if (rt.learnerTurn && !closedTurns.has(rt.learnerTurn)) rt.learnerTurn.speechEndAt = t;
  rt.lastVoiceAt = t;
  avatar.setLearnerSpeaking(false);
  evidence.event('ptt_up');
  updateMicLabel();
  setAwaiting(true);
}

const isTyping = (target) => target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable);

window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyR' && !e.repeat && !e.metaKey && !e.ctrlKey && !isTyping(e.target) && rt.sessionVad === 'ptt' && rt.active) {
    e.preventDefault();
    pttStart();
  }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'KeyR') pttEnd();
});
window.addEventListener('blur', pttEnd);
els.pttBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  pttStart();
});
els.pttBtn.addEventListener('pointerup', pttEnd);
els.pttBtn.addEventListener('pointerleave', pttEnd);

/**
 * Automatic turn-taking keeps the mic open. On laptop speakers it then hears the
 * patient's own voice, and Gemini takes that as the learner interrupting: the reply
 * stops after a word (its transcript is already complete) or turns into noise. With
 * speakerSafe (the default) the mic closes while the patient talks.
 */
function micOpen() {
  const s = state.session;
  const tail = Boolean(rt.heygen) && performance.now() < (rt.micHoldUntil ?? 0); // HeyGen's voice plays a little after its "ended" event
  // rt.replying: Gemini has started answering (codes or audio) but its voice may not be audible yet
  return !rt.muted && !((rt.patientSpeaking || rt.replying || tail) && (s.speakerSafe || !s.bargeIn));
}

/** Re-apply the mic gate in automatic turn-taking (push-to-talk opens the mic only while held). */
function regateMic() {
  if (rt.active && rt.sessionVad === 'auto') rt.mic?.setForwarding(micOpen());
}

/** Gemini started or finished a reply. */
function setReplying(on) {
  if (rt.replying === on) return;
  rt.replying = on;
  regateMic();
}

function toggleMute() {
  if (!rt.active) return;
  rt.muted = !rt.muted;
  els.muteBtn.setAttribute('aria-pressed', String(rt.muted));
  els.muteBtn.textContent = rt.muted ? 'Unmute mic' : 'Mute mic';
  rt.mic?.setForwarding(micOpen());
  if (rt.muted) rt.live.audioStreamEnd();
  evidence.event(rt.muted ? 'mic_muted' : 'mic_unmuted');
  updateMicLabel();
}

function updateMicLabel() {
  els.micLabel.textContent = !rt.active ? 'Mic off' : rt.sessionVad === 'ptt' ? (rt.pttDown ? 'Talking…' : 'Hold R to talk') : rt.muted ? 'Muted' : 'Mic live';
}

els.textForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = els.textInput.value.trim();
  if (!text || !rt.active) return;
  els.textInput.value = '';
  if (rt.learnerTurn) closeLearnerTurn(rt.learnerTurn);
  const turn = ensureLearnerTurn('typed');
  turn.text = text;
  turn.speechEndAt = evidence.t();
  updateBubble(turn);
  rt.live.sendText(text);
  setAwaiting(true);
});

async function startCamera() {
  if (rt.camera) return;
  try {
    // share the session recording's camera: opening the webcam a second time with other settings can make
    // it change resolution, which an MP4 recording cannot follow inside one file
    const live = rt.recCamera?.getVideoTracks()[0]?.readyState === 'live';
    const stream = live ? rt.recCamera.clone() : await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } } });
    if (!rt.active && !rt.connecting) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    rt.camera = stream;
    els.cameraPreview.srcObject = stream;
    els.cameraPreview.hidden = false;
    els.cameraPreview.play().catch(() => {});
    const canvas = document.createElement('canvas');
    rt.cameraTimer = setInterval(() => {
      const v = els.cameraPreview;
      if (!rt.live?.isOpen || rt.cardShown || !v.videoWidth) return;
      const scale = Math.min(1, 768 / Math.max(v.videoWidth, v.videoHeight));
      canvas.width = Math.round(v.videoWidth * scale);
      canvas.height = Math.round(v.videoHeight * scale);
      canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
      rt.live.sendVideoFrame(canvas.toDataURL('image/jpeg', 0.7).split(',')[1]);
    }, 1000);
    evidence.event('camera_on');
  } catch (err) {
    notice(`Camera unavailable: ${err.message}`, 'warn');
    state.session.camera = false;
    save();
    renderSessionPanel();
  }
}

// ---- Session recording (session-recorder.js; saved by recordings.js) --------------------------------------

// RTC SDKs (Vidu's) can play the voice on an <audio> they create but never put in the page, so a page search
// cannot find it: remember every media element that plays a live stream.
const playedMedia = new Set();
{
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    playedMedia.add(this); // its stream may be attached after play(); checked when the recording looks
    if (playedMedia.size > 40) for (const el of playedMedia) if (!el.isConnected && !(el.srcObject instanceof MediaStream)) playedMedia.delete(el);
    return play.apply(this, args);
  };
}

/**
 * The patient's voice as it plays right now, for the recording: the page's own player (3D, 2D), and the
 * audio of any avatar video or audio element (Vidu's RTC video, HeyGen's <audio>, Live Avatar's video).
 */
function patientAudioSources() {
  const out = [];
  const p = rt.player;
  if (p?.ctx && p.output && p.ctx.state !== 'closed') {
    if (!p.recTap) {
      p.recTap = p.ctx.createMediaStreamDestination();
      p.output.connect(p.recTap);
    }
    const t = p.recTap.stream.getAudioTracks()[0];
    if (t) out.push({ key: 'player', track: t });
  }
  for (const el of new Set([...document.querySelectorAll('audio, video'), ...playedMedia])) {
    if (el === els.cameraPreview) continue;
    if (!(el.srcObject instanceof MediaStream)) {
      if (el.isConnected === false) playedMedia.delete(el);
      continue;
    }
    // the same track id is the same voice, whichever element plays it
    const who = el === els.avatarVideo ? 'avatar-video' : el.dataset?.heygen != null ? 'heygen-audio' : el.isConnected ? el.tagName.toLowerCase() : `sdk-${el.tagName.toLowerCase()}`;
    for (const t of el.srcObject.getAudioTracks()) out.push({ key: `${who}:${t.id.slice(0, 8)}`, track: t });
  }
  // Live Avatar video plays through Media Source Extensions (no MediaStream): capture what the element plays
  if (rt.video && !(els.avatarVideo.srcObject instanceof MediaStream) && els.avatarVideo.captureStream && !els.avatarVideo.paused) {
    els.avatarVideo.recCapture ??= els.avatarVideo.captureStream();
    for (const t of els.avatarVideo.recCapture.getAudioTracks()) out.push({ key: `live-avatar:${t.id}`, track: t });
  }
  return out;
}

const mmss = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

async function startRecording() {
  const s = state.session;
  const p = currentProfile();
  const rec = new SessionRecorder({ onTick: (sec) => (els.recTime.textContent = mmss(sec)), log: (m) => evidence.event('recording', { note: m }), partMeta: (a, b) => ({ ...expressionMeta(a, b), ...movementMeta(a, b) }) });
  rt.recorder = rec;
  try {
    const info = await rec.start({
      camera: rt.recCamera,
      mic: rt.mic?.stream ?? null,
      patientSources: patientAudioSources,
      meta: { patient: p.name, avatarMode: s.avatarMode, task: currentTask().label, ...(studentMode ? { student: rt.student?.name ?? null } : {}) },
      aiCopy: studentMode && Boolean(rt.config?.analysisVideo), // a small video copy for the AI, only if the server sends video to it
    });
    if (rt.recorder !== rec) return void rec.stop(); // the session ended while the recording was starting
    rememberRecordings([info]);
    evidence.event('recording_started', { id: info.id, type: info.type, camera: Boolean(rt.recCamera) });
    els.recBadge.hidden = false;
    // the student sees what is recorded (unless the camera is already shown for Gemini)
    if (rt.recCamera && !rt.camera) {
      els.cameraPreview.srcObject = rt.recCamera;
      els.cameraPreview.hidden = false;
      els.cameraPreview.play().catch(() => {});
    }
    if (!rt.recCamera) notice(`Camera unavailable (${rt.recCameraError?.name || rt.recCameraError?.message || 'none found'}): the session is recorded with both voices but no video.`, 'warn');
  } catch (err) {
    if (rt.recorder === rec) rt.recorder = null;
    rt.recCamera?.getTracks().forEach((t) => t.stop());
    rt.recCamera = null;
    evidence.event('recording_failed', { message: err.message });
    notice(`This session is not being recorded: ${err.message}`, 'warn');
  }
}

/**
 * The facial-expression timeline within one recording part (performance-time ms from its start to its end), in
 * that video's own seconds, for its record: a part closed mid-session (the camera changed resolution) gets its
 * own span, the last part the rest.
 */
function expressionMeta(startedAt, endedAt) {
  const ex = rt.expression?.summary() ?? rt.expressionSummary;
  if (!ex?.segments?.length || !startedAt) return {};
  const s0 = startedAt / 1000, s1 = endedAt / 1000;
  const at = (sec) => Math.round((Math.min(Math.max(sec, s0), s1) - s0) * 10) / 10;
  const expressions = ex.segments.map((x) => ({ e: x.emotion, s: at(x.start), d: Math.round((at(x.end) - at(x.start)) * 10) / 10 })).filter((x) => x.d > 0);
  if (!expressions.length) return {};
  const total = {};
  for (const x of expressions) total[x.e] = (total[x.e] ?? 0) + x.d;
  return { expressions, expressionMain: Object.entries(total).sort((a, b) => b[1] - a[1])[0][0] };
}

/** The student's movements within one recording part, in that video's own seconds (as expressionMeta). */
function movementMeta(startedAt, endedAt) {
  const mv = rt.movement?.summary() ?? rt.movementSummary;
  if (!mv || !startedAt) return {};
  const s0 = startedAt / 1000, s1 = endedAt / 1000;
  const at = (sec) => Math.round((Math.min(Math.max(sec, s0), s1) - s0) * 10) / 10;
  const segments = mv.segments.filter((x) => x.end > s0 && x.start < s1).map((x) => ({ k: x.kind, s: at(x.start), d: Math.round((at(x.end) - at(x.start)) * 10) / 10 })).filter((x) => x.d > 0);
  const events = mv.events.filter((e) => e.t >= s0 && e.t <= s1).map((e) => ({ k: e.kind, s: at(e.t) }));
  if (!segments.length && !events.length) return {};
  return { movement: { segments, events } };
}

// The recordings this browser made: on a hosted copy the server lists only these (each recording's own token)
const MY_RECORDINGS_KEY = 'vovipa-my-recordings';
const recordingToken = (r) => r?.token ?? (r?.file ? new URL(r.file, location.href).searchParams.get('t') : null);
function myRecordingTokens() {
  try {
    const list = JSON.parse(localStorage.getItem(MY_RECORDINGS_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((t) => /^[0-9a-f]{32}$/.test(t)) : [];
  } catch {
    return [];
  }
}
function rememberRecordings(records) {
  const add = records.map(recordingToken).filter(Boolean);
  if (!add.length) return;
  const list = [...new Set([...add, ...myRecordingTokens()])].slice(0, 100);
  try {
    localStorage.setItem(MY_RECORDINGS_KEY, JSON.stringify(list));
  } catch {}
}

/** End of the session: stop, save, tell the student where the video is. */
function stopRecording() {
  const rec = rt.recorder;
  const camera = rt.recCamera;
  rt.recorder = null;
  rt.recCamera = null;
  els.recBadge.hidden = true;
  if (!rt.camera && els.cameraPreview.srcObject === camera && camera) {
    els.cameraPreview.hidden = true;
    els.cameraPreview.srcObject = null;
  }
  const done = () => camera?.getTracks().forEach((t) => t.stop());
  if (!rec) return done(), Promise.resolve(null);
  // each part's record gets the expression timeline of its own span (expressionMeta, called as it closes)
  return rec
    .stop({ turns: evidence.turns?.length ?? null })
    .then((r) => {
      done();
      if (!r) return null;
      const parts = r.parts ?? [r];
      rememberRecordings(parts);
      embedPost('recording_saved', { id: r.id, seconds: Math.round(r.seconds * 10) / 10, complete: r.complete, urls: parts.map((x) => new URL(withKey(x.file), location.href).href) });
      evidence.event('recording_saved', { id: r.id, seconds: Math.round(r.seconds), complete: r.complete, files: parts.map((x) => x.file) });
      if (r.complete && !studentMode) sys(`Recording saved (${mmss(r.seconds)}${parts.length > 1 ? `, in ${parts.length} parts because the camera changed resolution` : ''}): Evidence tab → Recordings.`);
      const unsaved = parts.filter((x) => x.local);
      if (unsaved.length) {
        const download = () =>
          unsaved.forEach((x) => h('a', { href: URL.createObjectURL(x.local), download: `voice-session-${x.id}.${/mp4/.test(x.local.type) ? 'mp4' : /audio/.test(x.local.type) ? 'weba' : 'webm'}` }).click());
        const from = unsaved.find((x) => x.localFrom > 0)?.localFrom;
        notice(`The server did not get the whole recording${from ? ` (it has the first ${mmss(from)})` : ''}. Download the rest now so nothing is lost.`, 'warn', [['Download the recording', download]]);
      }
      rt.recordings = null;
      renderEvidencePanel();
      return r;
    })
    .catch((err) => {
      done();
      evidence.event('recording_failed', { message: err.message });
      return null;
    });
}

function stopCamera() {
  clearInterval(rt.cameraTimer);
  if (rt.camera) evidence.event('camera_off');
  rt.camera?.getTracks().forEach((t) => t.stop());
  rt.camera = null;
  if (rt.recorder && rt.recCamera) {
    els.cameraPreview.srcObject = rt.recCamera; // still recording: keep showing what is recorded
    els.cameraPreview.play().catch(() => {});
    return;
  }
  els.cameraPreview.hidden = true;
  els.cameraPreview.srcObject = null;
}

// ===========================================================================
// Stage notices and stimuli

function notice(message, tone = 'warn', actions) {
  els.stageNotice.dataset.tone = tone;
  els.stageNotice.replaceChildren(
    h('div', {}, message),
    h('div', { class: 'row' }, (actions ?? []).map(([label, fn]) => button(label, fn)), button('Dismiss', hideNotice)),
  );
  els.stageNotice.hidden = false;
}

function hideNotice() {
  els.stageNotice.hidden = true;
}

function showStimulus(item, kind) {
  if (kind === 'naming') {
    els.stimulus.className = 'stimulus';
    els.stimulus.textContent = item.emoji;
  } else {
    els.stimulus.className = 'stimulus text';
    els.stimulus.textContent = item.stem ?? item.prompt;
  }
  els.stimulus.hidden = false;
}

function hideStimulus() {
  els.stimulus.hidden = true;
  rt.cardShown = false;
  // the card on her table goes blank too (between items, at the end of the task); looks already queued in the
  // bridge still play (rt.cardQ keeps count)
  rt.tableCard?.clear();
  rt.cardLook = null;
}

/**
 * The naming item on the picture card standing on her table (Vidu, a photo with a card: table-card.js). The
 * picture appears on the card and the bridge (vidu.js lookAt) has her lean forward and look at it for about four
 * seconds, without touching it. Vidu starts 4-10 s after the text, so the page watches her head in the video
 * (watchTable): once she has leaned in and sat back up, she is asked to name the picture.
 * again: the same item once more (Show card again); not while she is already looking at it.
 */
function lookAtCard(item, { again = false } = {}) {
  const card = tableCardObject();
  if (!card || !rt.tableCard) return false;
  if (again && rt.cardLook) return true; // she is looking at it already
  if (again) rt.live?.sendContext(cardItemDirection(item, { again: true }));
  rt.tableCard.capture(); // the card on its spot (once), and her head as she sits now
  if (rt.cardHeld) rt.tableCard.item = item; // Vidu moved the card: the picture goes on once it stands there again
  else rt.tableCard.show(item);
  rt.cardShown = true;
  // the bridge plays looks one after another: which one is this item's
  const q = (rt.cardQ ??= { sent: 0, started: 0 });
  q.sent++;
  rt.cardLook = { itemId: item.id, item, n: q.sent, t0: performance.now(), leanMs: 0, backMs: 0 };
  rt.live?.sendRelay({ liveAvatarCommand: 'look_at', object: card.name });
  evidence.event('card_look', { itemId: item.id, target: item.target, again });
  watchTable();
  return true;
}

/**
 * Four times a second, while the card is on her table: the card itself (should Vidu move it after all, no picture
 * on its empty spot), and, during a look, her head (leaning in to the card, then sitting back up).
 */
function watchTable() {
  if (rt.tableWatch) return;
  const STEP = 250;
  rt.tableWatch = setInterval(() => {
    const tc = rt.tableCard;
    if (!tc) {
      clearInterval(rt.tableWatch);
      rt.tableWatch = null;
      return;
    }
    const now = performance.now();
    const { card, head } = tc.readings();
    if (card != null) {
      if (card <= 0.6) [rt.cardAwayMs, rt.cardBackMs] = [(rt.cardAwayMs ?? 0) + STEP, 0];
      else if (card >= 0.75) [rt.cardBackMs, rt.cardAwayMs] = [(rt.cardBackMs ?? 0) + STEP, 0];
      if (!rt.cardHeld && rt.cardAwayMs >= 500) {
        rt.cardHeld = true;
        tc.hide();
        evidence.event('card_moved', { itemId: rt.cardLook?.itemId ?? null });
      }
      if (rt.cardHeld && rt.cardBackMs >= 1000) {
        rt.cardHeld = false;
        if (tc.item) tc.show();
      }
    }
    const l = rt.cardLook, q = rt.cardQ;
    if (!l || !q || q.started < l.n || !l.startedAt) return; // this item's look has not started (an earlier one is playing)
    const s = (t) => Math.round((now - t) / 100) / 10;
    if (head != null) {
      if (head <= 0.6) [l.leanMs, l.backMs] = [l.leanMs + STEP, 0];
      else if (head >= 0.75) [l.backMs, l.leanMs] = [l.backMs + STEP, 0];
      if (!l.leanAt && l.leanMs >= 750) {
        l.leanAt = now - l.leanMs;
        evidence.event('card_lean', { itemId: l.itemId, afterLookS: s(l.t0) });
      }
      // she has looked and sat back up; or she is still bent over it well past the four seconds; or Vidu did not lean
      if (l.leanAt && l.backMs >= 750 && now - l.leanAt >= 2000) return cardLookDone('sat back', s(l.t0));
      if (l.leanAt && now - l.leanAt > 8000) return cardLookDone('still looking', s(l.t0));
      if (!l.leanAt && now - l.startedAt > 15000) return cardLookDone('no lean seen', s(l.t0));
    } else if (now - l.startedAt > 11000) {
      return cardLookDone('by the clock', s(l.t0)); // no head to watch (an uploaded photo): her usual timing
    }
    if (now - l.t0 > 45000) cardLookDone('timeout', s(l.t0));
  }, STEP);
}

/** She has looked at the card: she tries to name the picture. */
function cardLookDone(why, afterLookS) {
  const look = rt.cardLook;
  rt.cardLook = null;
  if (!look || rt.task.record?.itemId !== look.itemId) return; // the item has moved on
  evidence.event('card_looked', { itemId: look.itemId, why, afterLookS });
  rt.live?.sendContext(cardNameDirection(look.item), true);
}

// ===========================================================================
// Tasks

function beginTask() {
  const task = currentTask();
  if (!rt.active) return;
  rt.task = { started: true, index: 0, record: null, timer: null };
  rt.live.sendContext(`[Stage direction] ${task.direction}`);
  evidence.event('task_start', { taskId: task.id, section: task.section });
  if (evidence.session) evidence.session.taskLabel = task.label;
  sys(`Task started: ${task.section !== '—' ? `${task.section} · ` : ''}${task.label}`);
  if (task.items.length) presentItem();
  renderTaskPanel();
}

function presentItem() {
  const task = currentTask();
  const item = task.items[rt.task.index];
  if (!item || !rt.live) return;
  rt.task.record = { taskId: task.id, section: task.section, itemId: item.id, target: item.target, presentedAt: evidence.t(), cues: [], outcome: null };
  rt.task.hints = 0; // cues revealed by Hint for this item
  // Vidu with a picture card on her table: the picture goes on that card, she looks at it, then names it
  const onCard = task.kind === 'naming' && cardMode();
  rt.live.sendContext(onCard ? cardItemDirection(item) : itemDirection(task, item));
  if (task.kind === 'naming') {
    if (onCard) lookAtCard(item);
    else {
      showStimulus(item, 'naming');
      rt.cardShown = true;
    }
    rt.live.sendVideoFrame(renderCardJpeg(item));
  } else if (task.kind === 'fluency') {
    hideStimulus();
  } else {
    showStimulus(item, task.kind);
  }
  evidence.event('stimulus', { taskId: task.id, itemId: item.id, target: item.target });
  sys(`Item ${rt.task.index + 1}/${task.items.length}: ${item.target}`);
}

function recordOutcome(outcome, extra = {}) {
  const r = rt.task.record;
  if (!r) return;
  r.outcome = outcome;
  r.recordedAt = evidence.t();
  Object.assign(r, extra);
  r.patientResponse = evidence.turns
    .filter((t) => t.role === 'patient' && t.startedAt >= r.presentedAt)
    .map((t) => t.text.trim())
    .filter(Boolean)
    .join(' / ');
  evidence.addTaskEvidence(structuredClone(r));
  evidence.event('item_outcome', { taskId: r.taskId, itemId: r.itemId, outcome, cues: r.cues.length, hints: r.hints?.length ?? 0, ...extra });
  const label = OUTCOMES.find((o) => o.id === outcome)?.label ?? `${extra.count ?? '?'} items`;
  sys(`Recorded “${r.target}”: ${label}`);
  hideStimulus();
  clearInterval(rt.task.timer);
  rt.task.index++;
  rt.task.record = null;
  const task = currentTask();
  if (rt.task.index < task.items.length) presentItem();
  else sys('All items recorded. Select “Complete task” to mark task progress.');
  renderTaskPanel();
}

function completeTask() {
  const task = currentTask();
  evidence.completeTask(task.id);
  rt.live?.sendContext('[Stage direction] The task is finished. Continue a natural conversation with the clinician.');
  sys(`Task complete: ${task.label}`);
  clearInterval(rt.task.timer);
  rt.task = { started: false, index: 0, record: null, timer: null };
  hideStimulus();
  renderTaskPanel();
}

/**
 * Hint: reveal the item's next cue (meaning → first sound → model), one per click, as suggested wording for the
 * student. Revealing is not giving: it is logged as a hint; the student logs the cue if they then use it.
 */
function revealHint() {
  const task = currentTask();
  const item = task.items[rt.task.index];
  const cues = itemCues(item);
  const n = rt.task.hints ?? 0;
  if (!item || n >= cues.length) return;
  rt.task.hints = n + 1;
  evidence.event('hint', { itemId: item.id, n: n + 1, cueType: cues[n].type });
  if (rt.task.record) (rt.task.record.hints ??= []).push({ type: cues[n].type, t: evidence.t() });
  renderTaskPanel();
}

/** The Hint button and the cues revealed so far, for the current item. */
function hintBlock(item) {
  const cues = itemCues(item);
  const n = rt.task.hints ?? 0;
  return h(
    'div',
    {},
    cues.slice(0, n).map((c, i) => note(`Cue ${i + 1} · ${c.label}: ${c.text}`)),
    h(
      'div',
      { class: 'row' },
      button(n < cues.length ? `Hint (${n + 1} of ${cues.length}: ${cues[n].label.toLowerCase()})` : 'No more hints', revealHint, { disabled: !rt.active || n >= cues.length }),
    ),
  );
}

function logCue(cue) {
  if (!rt.active) return;
  evidence.event('cue', { cueType: cue.id, itemId: rt.task.record?.itemId ?? null });
  rt.task.record?.cues.push({ type: cue.id, t: evidence.t() });
  sys(`Cue logged: ${cue.label}`);
  renderTaskPanel();
}

function startFluencyTimer(seconds, display) {
  clearInterval(rt.task.timer);
  const end = performance.now() + seconds * 1000;
  evidence.event('fluency_timer_start', { seconds });
  rt.task.timer = setInterval(() => {
    const left = Math.max(0, end - performance.now());
    display.textContent = `${Math.ceil(left / 1000)} s`;
    if (left <= 0) {
      clearInterval(rt.task.timer);
      evidence.event('fluency_time_up');
      sys('Time is up');
    }
  }, 200);
}

// ===========================================================================
// Panels

function renderPatientPanel() {
  const p = currentProfile();
  const preview = textInput({ multiline: true, rows: 12, mono: true, readonly: true, value: buildSystemPrompt(p, { emitCodes: state.session.emitCodes }) });
  const refresh = () => (preview.value = buildSystemPrompt(p, { emitCodes: state.session.emitCodes }));
  const set =
    (key, { rerender = false } = {}) =>
    (v) => {
      p[key] = v;
      save();
      markSetupDirty();
      refresh();
      if (key === 'name') updateStageName();
      if (rerender) renderPatientPanel();
    };

  fill($('panel-patient'), 
    group(
      'Patient profile',
      h(
        'div',
        { class: 'row' },
        h('div', { style: 'flex:1' }, select({
          options: Object.values(state.profiles).map((x) => [x.id, x.name || x.id]),
          value: state.profileId,
          onChange: (id) => {
            state.profileId = id;
            save();
            markSetupDirty();
            updateStageName();
            renderPatientPanel();
            syncCharacter(); // each profile has its own 3D character
            applyAvatarMode(); // and its own HeyGen avatar
          },
        })),
        button('Reset profile', () => {
          state.profiles[p.id] = structuredClone(DEFAULT_PROFILES[p.id]);
          save();
          markSetupDirty();
          updateStageName();
          renderPatientPanel();
          syncCharacter();
        }),
      ),
      note('Sample profiles for exploration only. They are not clinically validated and are not the VOICE production PatientProfile prompts.'),
    ),
    group(
      'Identity',
      textInput({ label: 'Name', value: p.name, onInput: set('name') }),
      h('div', { class: 'grid-2' }, textInput({ label: 'Age', type: 'number', value: p.age, onInput: set('age') }), textInput({ label: 'Months post-onset', type: 'number', value: p.monthsPostOnset, onInput: set('monthsPostOnset') })),
      textInput({ label: 'Background', value: p.background, multiline: true, rows: 3, onInput: set('background') }),
      textInput({ label: 'Etiology', value: p.etiology, onInput: set('etiology') }),
    ),
    group(
      'Speech and language',
      h(
        'div',
        { class: 'grid-2' },
        select({ label: 'Aphasia type', options: Object.entries(APHASIA_TYPES).map(([k, v]) => [k, v.label]), value: p.aphasiaType, onChange: set('aphasiaType', { rerender: true }) }),
        select({ label: 'Severity', options: Object.keys(SEVERITIES).map((k) => [k, k]), value: p.severity, onChange: set('severity') }),
      ),
      note(APHASIA_TYPES[p.aphasiaType]?.desc ?? ''),
      range({ label: 'Word-finding difficulty', min: 0, max: 100, value: p.wordFinding, format: (v) => `${v}%`, onInput: set('wordFinding') }),
      range({ label: 'Independent naming success', min: 0, max: 100, value: p.namingAccuracy, format: (v) => `${v}%`, onInput: set('namingAccuracy') }),
      range({ label: 'Fillers and pauses', min: 0, max: 100, value: p.fillers, format: (v) => `${v}%`, onInput: set('fillers') }),
      range({ label: 'Frustration tendency', min: 0, max: 100, value: p.frustration, format: (v) => `${v}%`, onInput: set('frustration') }),
      h(
        'div',
        { class: 'grid-2' },
        select({ label: 'Paraphasias', options: [['none', 'None'], ['occasional', 'Occasional'], ['frequent', 'Frequent']], value: p.paraphasias, onChange: set('paraphasias') }),
        select({ label: 'Paraphasia kind', options: [['semantic', 'Semantic'], ['phonemic', 'Phonemic'], ['mixed', 'Mixed']], value: p.paraphasiaKind, onChange: set('paraphasiaKind') }),
      ),
      select({
        label: 'Most helpful cues',
        options: [['phonemic', 'Phonemic (first sound)'], ['semantic', 'Semantic (function, category)'], ['both', 'Both'], ['little', 'Cues help little']],
        value: p.cueResponse,
        onChange: set('cueResponse'),
      }),
      textInput({ label: 'Speech rate', value: p.speechRate, onInput: set('speechRate') }),
      textInput({ label: 'Comprehension', value: p.comprehension, multiline: true, rows: 2, onInput: set('comprehension') }),
      textInput({ label: 'Personality and habits', value: p.notes, multiline: true, rows: 3, onInput: set('notes') }),
      textInput({ label: 'Specific behaviours (one per line, applied every turn)', value: p.behaviours ?? '', multiline: true, rows: 6, onInput: set('behaviours') }),
    ),
    group(
      'Voice and language',
      h(
        'div',
        { class: 'grid-2' },
        select({
          label: 'Gemini voice',
          options: VOICES.map(([v, d, g]) => [v, `${v} · ${d} · ${g === 'female' ? 'female-sounding' : 'male-sounding'}`]),
          value: p.voice,
          onChange: set('voice'),
        }),
        select({ label: 'Patient language', options: LANGUAGES.map((l) => [l, l]), value: p.language, onChange: set('language') }),
      ),
      textInput({
        label: 'How the patient sounds',
        value: p.voiceDirection,
        multiline: true,
        rows: 3,
        placeholder: 'Pitch, pace, accent, warmth, effort, laughter…',
        onInput: set('voiceDirection'),
      }),
      note('The voice sets the timbre; this description steers delivery (pace, accent, pauses, emotion) and is added to the prompt. Gemini 3.8 Live detects the spoken language automatically; the language setting tells the patient which language to answer in.'),
    ),
    group(
      'System prompt',
      note('Generated from the fields above and sent as systemInstruction, the counterpart of PatientProfile.dialogueConfig.systemPrompt in VOICE.'),
      preview,
      textInput({
        label: 'VOICE patient prompt or custom prompt (optional)',
        value: p.promptOverride,
        multiline: true,
        rows: 6,
        placeholder: 'Paste the patient’s VOICE PatientProfile prompt (dialogueConfig.systemPrompt) or any full system prompt. It replaces the generated prompt above.',
        onInput: set('promptOverride'),
      }),
      check({
        label: 'Adapt a VOICE text-pipeline prompt for live voice (JSON fields become speech + set_patient_state codes)',
        checked: p.adaptVoicePrompt !== false,
        onChange: set('adaptVoicePrompt'),
      }),
      h('div', { class: 'row' }, button('Copy prompt', () => navigator.clipboard?.writeText(preview.value))),
    ),
  );
}

function renderAvatarPanel() {
  const s = state.session;
  const T = state.tuning;
  const setT =
    (section, key, { rerender = false } = {}) =>
    (v) => {
      T[section][key] = v;
      applyTuning();
      if (rerender) renderAvatarPanel();
    };
  const pct = (v) => `${Math.round(v * 100)}%`;
  const ms = (v) => `${v} ms`;

  // ---- mode
  const backendLabel = s.backend === 'vertex' ? 'Google Cloud' : 'Gemini API key';
  const modeGroup = group(
    'Avatar mode',
    select({
      options: [['3d', '3D patient · audio output'], ['heygen', "HeyGen LiveAvatar · photoreal video, Gemini's voice"], ['vidu', "Vidu S2 · photoreal video from one image, Gemini's voice"], ['local', '2D tunable avatar · audio output'], ['live', 'Gemini Live Avatar · video output']],
      value: s.avatarMode,
      onChange: (v) => {
        s.avatarMode = v;
        save();
        markSetupDirty();
        applyAvatarMode();
        renderAvatarPanel();
      },
    }),
    s.avatarMode === 'live'
      ? h(
          'p',
          { class: s.backend === 'vertex' ? 'callout' : 'callout warn' },
          s.backend === 'vertex'
            ? 'The model renders the patient as video (fragmented MP4, about 704×1280 at 24 fps) with its own lip sync and expressions. The emotion and motion codes are still logged as evidence.'
            : `Backend: ${backendLabel}. Google documents Live Avatar for the Google Cloud Agent Platform, not for API-key sessions. Starting a session will test it and report the server's answer. To get video, switch the backend in the Session tab.`,
        )
      : s.avatarMode === 'heygen'
        ? h('p', { class: 'callout' }, 'Gemini still plays the patient: the prompt, the aphasia behaviour, the voice and the 0–9 codes. HeyGen LiveAvatar renders a photoreal face lip-synced to that voice (avatar-only "LITE" mode, 1 LiveAvatar credit per minute). The codes are logged; the HeyGen face takes its expression from the voice.')
      : s.avatarMode === 'vidu'
        ? h('p', { class: 'callout' }, "Gemini still plays the patient: the prompt, the aphasia behaviour, the voice and the 0–9 codes. Vidu S2 (Component Edition) animates one image of the patient, lip-synced to that voice. The student's words and the 0–9 codes can go to Vidu as instructions, so the character can act and show emotion. Cost: 1 Vidu credit per second.")
      : s.avatarMode === '3d'
        ? h('p', { class: 'callout' }, `Works with the ${backendLabel}. A rigged 3D patient: 52 ARKit blendshapes plus FACS action units for expressions, 15 visemes for lip sync (aligned to the transcript), and head and shoulder motion, all driven by VOICE's 0–9 emotion and motion codes.`)
        : h('p', { class: 'callout' }, `Works with the ${backendLabel}. The model speaks; this avatar takes lip sync from the audio and its transcript, and face and body motion from VOICE's 0–9 emotion and motion codes, sent through function calling.`),
    select({
      label: 'Screen shape (Widescreen suits Vidu and seated HeyGen avatars, whose video is 16:9)',
      options: [['portrait', 'Portrait 5:6'], ['wide', 'Widescreen 16:9']],
      value: s.stageShape === 'wide' ? 'wide' : 'portrait',
      onChange: (v) => {
        s.stageShape = v;
        save();
        applyStageShape();
        applyAvatarMode();
      },
    }),
  );

  // ---- live avatar settings
  let liveGroup = null;
  if (s.avatarMode === 'live') {
    const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg' });
    const custom = rt.customAvatar;
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        rt.customAvatar = await loadCustomAvatar(file);
      } catch (err) {
        notice(`Could not read the image: ${err.message}`, 'warn');
      }
      markSetupDirty();
      renderAvatarPanel();
    });
    liveGroup = group(
      'Gemini Live Avatar',
      select({
        label: 'Avatar source',
        options: [['preset', 'Prebuilt avatar'], ['custom', 'Custom image (allowlisted projects)']],
        value: s.avatarSource,
        onChange: (v) => {
          s.avatarSource = v;
          save();
          markSetupDirty();
          renderAvatarPanel();
        },
      }),
      s.avatarSource === 'preset'
        ? [
            textInput({ label: 'Avatar name', value: s.avatarName, onInput: (v) => ((s.avatarName = v.trim()), save(), markSetupDirty()) }),
            note('“Ben” is the prebuilt name in Google’s docs. Agent Platform Studio (Stream realtime → Live Avatar) lists the other names.'),
          ]
        : [
            fileInput,
            note('Requirements: PNG, at least 704×1280 (or 1280×704), 9:16 or 16:9, under 5 MB, head and shoulders, plain background, neutral expression. Only use faces you have consent and rights to use.'),
            custom
              ? h('div', { class: 'row' }, h('img', { class: 'preview-img', src: custom.previewUrl, alt: 'Custom avatar preview' }), h('div', {}, h('div', {}, `${custom.name} · ${custom.width}×${custom.height}`), custom.warnings.map((w) => note(w, 'warn'))))
              : null,
          ],
      h(
        'div',
        { class: 'grid-2' },
        select({ label: 'Video fit', options: [['cover', 'Fill (crop)'], ['contain', 'Fit (letterbox)']], value: s.framing.fit, onChange: (v) => ((s.framing.fit = v), save(), applyFraming()) }),
        range({ label: 'Zoom', min: 1, max: 2, step: 0.05, value: s.framing.zoom, format: (v) => `${v.toFixed(2)}×`, onInput: (v) => ((s.framing.zoom = v), save(), applyFraming()) }),
      ),
      range({ label: 'Vertical offset', min: -25, max: 25, step: 1, value: s.framing.offsetY, format: (v) => `${v}%`, onInput: (v) => ((s.framing.offsetY = v), save(), applyFraming()) }),
      h('pre', { class: 'code', id: 'avatarStats' }, rt.video ? '' : 'Stream statistics appear during a Live Avatar session.'),
    );
  }

  // ---- tests
  const testGroup = group(
    'Try expressions and motions',
    note('Emotion codes (VOICE dialogue contract, 0–9):'),
    h('div', { class: 'chips' }, EMOTIONS.map((label, i) => h('button', { class: 'chip', type: 'button', onclick: () => (avatar.setEmotion(i, 1), avatar.releaseEmotion(), showCodes(i, 0)) }, `${i} ${label}`))),
    note('Motion codes (original VOICE mapping, 0–9):'),
    h('div', { class: 'chips' }, MOTIONS.map((label, i) => h('button', { class: 'chip', type: 'button', onclick: () => (avatar.playMotion(i, 1), showCodes(0, i)) }, `${i} ${label}`))),
    h(
      'div',
      { class: 'row' },
      button('Test lip sync (babble)', async () => {
        const player = ensurePlayer();
        await player.resume();
        player.playTestBabble(3.5);
      }),
    ),
  );

  // ---- emotion preset editor
  const editorBody = h('div', { class: 'group', style: 'border:0;padding:0' });
  const previewToggle = check({
    label: 'Preview on the avatar while editing',
    checked: rt.previewing,
    onChange: (on) => {
      rt.previewing = on;
      avatar2d.preview(on ? T.emotions[rt.editorCode] : null);
    },
  });
  const renderEditor = () => {
    const preset = T.emotions[rt.editorCode] ?? (T.emotions[rt.editorCode] = {});
    if (rt.previewing) avatar2d.preview(preset);
    editorBody.replaceChildren(
      ...FACE_PARAMS.map((fp) =>
        range({
          label: fp.label,
          min: fp.min,
          max: fp.max,
          step: 0.05,
          value: preset[fp.key] ?? 0,
          format: (v) => v.toFixed(2),
          onInput: (v) => {
            if (v === 0) delete preset[fp.key];
            else preset[fp.key] = v;
            applyTuning();
            if (rt.previewing) avatar2d.preview(preset);
          },
        }),
      ),
    );
  };
  renderEditor();
  const editorGroup = group(
    'Emotion → face mapping',
    note('Each emotion code maps to a mix of face parameters, much as VOICE’s facial bridge maps labels onto base states, overlays and peaks.'),
    h(
      'div',
      { class: 'row' },
      h('div', { style: 'flex:1' }, select({
        options: EMOTIONS.map((l, i) => [String(i), `${i} · ${l}`]),
        value: String(rt.editorCode),
        onChange: (v) => {
          rt.editorCode = Number(v);
          renderEditor();
        },
      })),
      button('Reset this code', () => {
        T.emotions[rt.editorCode] = structuredClone(DEFAULT_EMOTION_PRESETS[rt.editorCode]);
        applyTuning();
        renderEditor();
      }),
    ),
    previewToggle,
    editorBody,
  );

  const localGroups = s.avatarMode !== 'local' ? [] : [
    group(
      'Appearance',
      colorField({ label: 'Skin', value: T.appearance.skin, swatches: ['#f3d2b6', '#e5b48f', '#d9a77f', '#b9825a', '#8d5a3b', '#5c3a24'], onInput: setT('appearance', 'skin') }),
      colorField({ label: 'Hair', value: T.appearance.hair, swatches: ['#2b2018', '#5a3a22', '#8a8a8a', '#c9c5bd', '#a5552a', '#d8b46a'], onInput: setT('appearance', 'hair') }),
      h(
        'div',
        { class: 'grid-2' },
        select({ label: 'Hair style', options: Object.entries(HAIR_STYLES), value: T.appearance.hairStyle, onChange: setT('appearance', 'hairStyle') }),
        colorField({ label: 'Eyes', value: T.appearance.eyes, onInput: setT('appearance', 'eyes') }),
      ),
      h('div', { class: 'grid-2' }, colorField({ label: 'Shirt', value: T.appearance.shirt, onInput: setT('appearance', 'shirt') }), colorField({ label: 'Backdrop', value: T.appearance.backdrop, onInput: setT('appearance', 'backdrop') })),
      range({ label: 'Age lines', min: 0, max: 1, step: 0.05, value: T.appearance.age, format: pct, onInput: setT('appearance', 'age') }),
      check({ label: 'Glasses', checked: T.appearance.glasses, onChange: setT('appearance', 'glasses') }),
    ),
    group(
      'Lip sync',
      ...lipSyncControls(),
      range({ label: 'Max mouth opening', min: 0.2, max: 1, step: 0.05, value: T.lipSync.maxOpen, format: pct, onInput: setT('lipSync', 'maxOpen') }),
      note('Audio-level fallback (used only without the timeline, e.g. the babble test). “Vowel shaping” uses the spectral centroid to switch between wide and rounded mouth shapes.'),
      range({ label: 'Gain', min: 0.5, max: 5, step: 0.1, value: T.lipSync.gain, format: (v) => `${v.toFixed(1)}×`, onInput: setT('lipSync', 'gain') }),
      range({ label: 'Noise gate', min: 0, max: 0.08, step: 0.002, value: T.lipSync.gate, format: (v) => v.toFixed(3), onInput: setT('lipSync', 'gate') }),
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Attack', min: 5, max: 150, step: 5, value: T.lipSync.attackMs, format: ms, onInput: setT('lipSync', 'attackMs') }),
        range({ label: 'Release', min: 20, max: 400, step: 10, value: T.lipSync.releaseMs, format: ms, onInput: setT('lipSync', 'releaseMs') }),
      ),
      check({ label: 'Vowel shaping', checked: T.lipSync.visemes, onChange: setT('lipSync', 'visemes') }),
    ),
    group(
      'Expression timing',
      range({ label: 'Global intensity', min: 0, max: 1.5, step: 0.05, value: T.expression.intensity, format: pct, onInput: setT('expression', 'intensity') }),
      range({ label: 'Transition time', min: 40, max: 1200, step: 20, value: T.expression.transitionMs, format: ms, onInput: setT('expression', 'transitionMs') }),
      range({ label: 'Hold after turn, then neutral', min: 0, max: 8000, step: 250, value: T.expression.holdAfterTurnMs, format: (v) => `${(v / 1000).toFixed(2)} s`, onInput: setT('expression', 'holdAfterTurnMs') }),
      check({ label: 'Processing presentation while waiting (brow tension, gaze aversion, faster blinks)', checked: T.expression.processing, onChange: setT('expression', 'processing') }),
      range({ label: 'Processing strength', min: 0, max: 1.5, step: 0.05, value: T.expression.processingStrength, format: pct, onInput: setT('expression', 'processingStrength') }),
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Blinks per minute', min: 0, max: 40, step: 1, value: T.blink.perMinute, onInput: setT('blink', 'perMinute') }),
        range({ label: 'Blink duration', min: 60, max: 400, step: 10, value: T.blink.durationMs, format: ms, onInput: setT('blink', 'durationMs') }),
      ),
    ),
    group(
      'Body motion',
      select({
        label: 'Motion trigger',
        options: [['audio', 'When audio playback starts (VOICE behavior)'], ['immediate', 'As soon as the code arrives']],
        value: T.motion.trigger,
        onChange: setT('motion', 'trigger'),
      }),
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Amplitude', min: 0, max: 2, step: 0.05, value: T.motion.amplitude, format: pct, onInput: setT('motion', 'amplitude') }),
        range({ label: 'Speed', min: 0.4, max: 2, step: 0.05, value: T.motion.speed, format: (v) => `${v.toFixed(2)}×`, onInput: setT('motion', 'speed') }),
      ),
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Idle sway', min: 0, max: 2, step: 0.05, value: T.motion.idleSway, format: pct, onInput: setT('motion', 'idleSway') }),
        range({ label: 'Breathing', min: 0, max: 2, step: 0.05, value: T.motion.breathing, format: pct, onInput: setT('motion', 'breathing') }),
      ),
      check({ label: 'Back-channel nods while the learner talks', checked: T.motion.backchannel, onChange: setT('motion', 'backchannel') }),
    ),
    editorGroup,
    group(
      'Tuning presets',
      h(
        'div',
        { class: 'row' },
        button('Export tuning JSON', () => download(`avatar-tuning.json`, JSON.stringify(state.tuning, null, 2))),
        importButton('Import tuning JSON', (json) => {
          state.tuning = deepMerge(structuredClone(DEFAULT_TUNING), json);
          applyTuning();
          renderAvatarPanel();
        }),
        button(
          'Reset all tuning',
          () => {
            state.tuning = structuredClone(DEFAULT_TUNING);
            applyTuning();
            renderAvatarPanel();
          },
          { cls: 'btn small danger' },
        ),
      ),
    ),
  ];

  let heygenGroup = null;
  if (s.avatarMode === 'heygen') {
    const p = currentProfile();
    const list = rt.heygenAvatars;
    if (rt.config?.liveAvatar && !list) queueMicrotask(loadHeygenAvatars);
    const sadFirst = (arr) => [...arr].sort((x, y) => Number(/\(sad\)/i.test(y.name)) - Number(/\(sad\)/i.test(x.name)));
    const all = [...(list?.mine ?? []), ...(list?.public ?? [])];
    const current = heygenAvatarFor(p);
    const chosen = all.find((a) => a.id === current);
    const label = (a, mine) => `${mine ? '★ ' : ''}${a.name}${a.type === 'IMAGE' ? ' · photo' : ''}${a.status && a.status !== 'ACTIVE' ? ` · ${a.status.toLowerCase()}` : ''}`;
    const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg' });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const b64 = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(',')[1]);
        fr.readAsDataURL(file);
      });
      createHeygenPhotoAvatar({ imageBase64: b64, mime: file.type || 'image/jpeg' });
    });
    heygenGroup = group(
      'HeyGen LiveAvatar',
      rt.config?.liveAvatar
        ? null
        : note('Add LIVEAVATAR_API_KEY to .env (a developer key from app.liveavatar.com/developers). No restart is needed; reload this page.', 'warn'),
      list?.error ? note(`Could not list avatars: ${list.error}`, 'warn') : null,
      list?.loading ? note('Loading avatars…') : null,
      select({
        label: `Avatar for ${p.name}`,
        options: [['', '— choose —'], ...(list?.mine ?? []).map((a) => [a.id, label(a, true)]), ...sadFirst(list?.public ?? []).map((a) => [a.id, label(a, false)]), ...(current && !chosen ? [[current, `${current} (not in the list yet)`]] : [])],
        value: current,
        disabled: s.heygen.sandbox,
        onChange: (v) => {
          p.heygenAvatarId = v;
          save();
          markSetupDirty();
          renderAvatarPanel();
        },
      }),
      chosen?.previewUrl ? h('img', { src: chosen.previewUrl, alt: `${chosen.name} preview`, style: 'width:100%;max-height:220px;object-fit:contain;border-radius:8px;background:#0b1220' }) : null,
      chosen && !/\(sad\)/i.test(chosen.name) && !s.heygen.sandbox
        ? (() => {
            // HeyGen's stock people come in emotion variants; "(Sad)" reads most like a struggling patient
            const person = chosen.name.split(/[ (]/)[0];
            const sad = all.find((x) => x.name.toLowerCase() === `${person.toLowerCase()} (sad)`);
            return h(
              'p',
              { class: 'note warn' },
              /fullbody/i.test(chosen.name) ? 'Full-body versions have a neutral face. ' : `${chosen.name} has a ${/(friendly|excited|curious)/i.test(chosen.name) ? 'cheerful' : 'neutral'} resting face. `,
              sad
                ? h('button', { class: 'btn small', type: 'button', onclick: () => ((p.heygenAvatarId = sad.id), save(), markSetupDirty(), renderAvatarPanel(), applyAvatarMode()) }, `Use ${sad.name}`)
                : 'A “(Sad)” variant looks most like a struggling patient.',
            );
          })()
        : null,
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Video zoom', min: 0.7, max: 1.8, step: 0.05, value: s.heygen.zoom ?? 1, format: (v) => `${v.toFixed(2)}×`, onInput: (v) => ((s.heygen.zoom = v), save(), applyFraming(), applyAvatarMode()) }),
        range({ label: 'Video vertical offset', min: -30, max: 30, step: 1, value: s.heygen.offsetY ?? 0, format: (v) => `${v}%`, onInput: (v) => ((s.heygen.offsetY = v), save(), applyFraming()) }),
      ),
      h(
        'div',
        { class: 'row' },
        button('Refresh list', loadHeygenAvatars, { disabled: !rt.config?.liveAvatar }),
        p.id === 'maria' ? button("Create from Maria's reference photo", () => createHeygenPhotoAvatar({ reference: 'maria' }), { disabled: !rt.config?.liveAvatar || Boolean(rt.heygenCreating), title: 'A HeyGen photo avatar made from assets/maria-reference/liveavatar-9x16.jpg (needs a custom-avatar slot on the LiveAvatar plan)' }) : null,
      ),
      h('label', { class: 'field' }, h('span', { class: 'label' }, 'Or create a photo avatar from an image (front-facing, evenly lit; only faces you have the right to use)'), fileInput),
      rt.heygenCreating ? note(rt.heygenCreating) : null,
      h(
        'div',
        { class: 'grid-2' },
        select({ label: 'Video quality', options: [['very_high', 'Very high'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']], value: s.heygen.quality, onChange: (v) => ((s.heygen.quality = v), save(), markSetupDirty()) }),
        check({ label: 'Sandbox (free, 1-minute sessions, stock avatar only)', checked: s.heygen.sandbox, onChange: (v) => ((s.heygen.sandbox = v), save(), markSetupDirty(), renderAvatarPanel()) }),
      ),
      check({ label: 'Check what the avatar says: transcribe its voice after each reply and compare it with the transcript', checked: s.heygen.checkSpeech !== false, onChange: (v) => ((s.heygen.checkSpeech = v), save()) }),
      note("Aphasia behaviour comes from the patient's profile (Patient tab). Use wired headphones or keep Session → Close the mic while the patient talks on."),
    );
  }

  const viduGroup = s.avatarMode === 'vidu' ? renderViduGroup() : null;
  fill($('panel-avatar'), modeGroup, liveGroup, heygenGroup, viduGroup, ['live', 'heygen', 'vidu'].includes(s.avatarMode) ? null : testGroup, s.avatarMode === '3d' ? render3dGroups() : null, localGroups);
}

// ---- 3D avatar panel --------------------------------------------------------

const prettyShape = (key) => {
  const both = key.endsWith('*');
  const k = both ? key.slice(0, -1) : key;
  const facs = /^(AU|HB|SR)_(\d+)_(.+)$/.exec(k);
  const words = (facs ? facs[3] : k).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return `${facs ? `${facs[1]}${facs[2]} ` : ''}${words[0].toUpperCase()}${words.slice(1)}${both ? ' (both sides)' : ''}`;
};

/** Shape choices for the editor: ARKit pairs collapse to "name*", then singles, then model-specific sets. */
function shapeChoices() {
  const names = avatar3d?.shapeNames ?? ARKIT;
  const pairs = new Set();
  const singles = [];
  for (const n of names) {
    const m = /^(.*)(Left|Right)$/.exec(n);
    if (m && !/^(AU|HB|SR)_/.test(n) && names.includes(`${m[1]}Left`) && names.includes(`${m[1]}Right`)) pairs.add(`${m[1]}*`);
    else singles.push(n);
  }
  return [...[...pairs].sort(), ...names.filter((n) => ARKIT.includes(n) && !/(Left|Right)$/.test(n)), ...names.filter((n) => /(Left|Right)$/.test(n) && ARKIT.includes(n)), ...singles.filter((n) => !ARKIT.includes(n))];
}

async function createPhotoCharacter(file, { base, name, options }, progress) {
  progress('Preparing the photo…');
  const { dataUrl } = await preparePhoto(file);
  const meta = { id: `photo-${Date.now().toString(36)}`, kind: 'photo', name: name.trim() || 'Custom patient', base, options, createdAt: new Date().toISOString() };
  await saveCustomCharacter(meta, { photoDataUrl: dataUrl });
  const previous = currentProfile().character;
  state.customCharacters.push(meta);
  currentProfile().character = meta.id;
  save();
  await syncCharacter(true);
  if (rt.loadedCharacter !== meta.id) {
    // The face could not be built: undo so the profile keeps a working character.
    state.customCharacters = state.customCharacters.filter((c) => c.id !== meta.id);
    currentProfile().character = previous;
    save();
    await deleteCustomCharacter(meta.id);
    await syncCharacter(true);
    return null;
  }
  return meta;
}

async function addGlbCharacter(file) {
  const meta = { id: `glb-${Date.now().toString(36)}`, kind: 'glb', name: file.name.replace(/\.glb$/i, ''), createdAt: new Date().toISOString() };
  await saveCustomCharacter(meta, { glbBuffer: await file.arrayBuffer() });
  state.customCharacters.push(meta);
  currentProfile().character = meta.id;
  save();
  await syncCharacter(true);
  return meta;
}

/** Lip-sync controls shared by the 2D and 3D avatar panels (stored in tuning3d.lipSync). */
function lipSyncControls() {
  const L = state.tuning3d.lipSync;
  const setL = (key) => (v) => {
    L[key] = v;
    applyTuning3d();
  };
  const ms = (v) => `${v} ms`;
  return [
    note('Each audio chunk is analysed before it plays. The transcript Gemini sends with the audio is turned into phonemes and aligned to the sound, so the lips close for m, b and p (not n, d or t), touch the teeth for f and v, round for oo and w, and push forward for sh and ch. Vowels follow the measured formants, and the opening follows the loudness. Audio that arrives before its transcript uses shapes from the sound alone.'),
    check({ label: 'Use the transcript for mouth shapes', checked: L.transcript, onChange: setL('transcript') }),
    range({ label: 'Wait for the transcript, at most', min: 0, max: 3000, step: 100, value: L.waitForTranscriptMs, format: (v) => (v ? `${(v / 1000).toFixed(1)} s` : 'off'), onInput: setL('waitForTranscriptMs') }),
    note('Holds the start of a reply until its first transcript arrives. When the transcript is on time there is no delay; when Gemini sends it late, the reply starts later by up to this much. Evidence logs each wait as lip_sync_wait.'),
    h(
      'div',
      { class: 'grid-2' },
      range({ label: 'Lookahead (playback buffer)', min: 60, max: 400, step: 10, value: L.lookaheadMs, format: ms, onInput: setL('lookaheadMs') }),
      range({ label: 'Lips lead the sound by', min: 0, max: 120, step: 5, value: L.leadMs, format: ms, onInput: setL('leadMs') }),
    ),
    range({ label: 'Audio output delay (raise for Bluetooth headphones if the lips move before you hear the sound)', min: 0, max: 400, step: 10, value: L.audioDelayMs, format: ms, onInput: setL('audioDelayMs') }),
    h(
      'div',
      { class: 'row' },
      button('Play sample: Maria (Gacrux)', () => playSampleSpeech('maria').catch((e) => sys(`Sample speech failed: ${e.message}`))),
      button('Play sample: Ben (Charon)', () => playSampleSpeech('ben').catch((e) => sys(`Sample speech failed: ${e.message}`))),
    ),
  ];
}

function render3dGroups() {
  const T3 = state.tuning3d;
  const p = currentProfile();
  const info = rt.characterInfo;
  const set3 =
    (section, key, { rerender = false } = {}) =>
    (v) => {
      if (section) T3[section][key] = v;
      else T3[key] = v;
      applyTuning3d();
      if (rerender) renderAvatarPanel();
    };
  const pct = (v) => `${Math.round(v * 100)}%`;
  const ms = (v) => `${v} ms`;
  const customs = state.customCharacters;

  const characterGroup = group(
    '3D patient',
    select({
      label: `Character for ${p.name}`,
      options: characterOptions(customs),
      value: currentCharacterId(),
      onChange: (id) => {
        p.character = id;
        save();
        markSetupDirty();
        syncCharacter();
        renderAvatarPanel();
      },
    }),
    info
      ? note(`${info.rigFamily === 'rocketbox' ? 'Rocketbox rig' : 'ARKit rig'} · ${info.arkitShapes} of 52 ARKit shapes${info.extraShapes ? ` + ${info.extraShapes} FACS and extra shapes` : ''} · ${info.visemes.length} of 15 visemes${info.boneCount ? ` · ${info.boneCount} bones` : ''}`)
      : note('Loading the character…'),
    info && info.arkitShapes === 0 ? note('This model has no ARKit blendshapes, so its face will not animate; head and body motion still work.', 'warn') : null,
    rt.characterReport ? note(`Face built from the photo: ${rt.characterReport.paintedPixels.toLocaleString()} face pixels mapped${rt.characterReport.hairColor ? `, hair recoloured to ${rt.characterReport.hairColor}` : ''}.`) : null,
    h(
      'div',
      { class: 'grid-2' },
      select({ label: 'Scene', options: [['clinic', 'Clinic room, seated at the table'], ['studio', 'Plain backdrop, standing']], value: T3.scene, onChange: set3(null, 'scene', { rerender: true }) }),
      select({ label: 'Framing', options: [['clinic', 'Across the table'], ['closeup', 'Close-up'], ['bust', 'Head and shoulders'], ['upper', 'Upper body']], value: T3.framing, onChange: set3(null, 'framing') }),
      select({ label: 'Lighting', options: [['clinic', 'Clinic, soft key light'], ['soft', 'Soft and even'], ['dramatic', 'Dramatic']], value: T3.lighting, onChange: set3(null, 'lighting') }),
    ),
    colorField({ label: 'Backdrop', value: T3.backdrop, swatches: ['#cfd8df', '#e6e1d8', '#d6e4dc', '#2b3238'], onInput: set3(null, 'backdrop') }),
    customs.length
      ? h(
          'div',
          { class: 'field' },
          h('span', { class: 'label' }, 'Your characters (stored in this browser)'),
          customs.map((c) =>
            h(
              'div',
              { class: 'row' },
              h('span', { style: 'flex:1' }, `${c.name} · ${c.kind === 'photo' ? 'from photo' : '3D model'}`),
              button('Delete', async () => {
                await deleteCustomCharacter(c.id);
                state.customCharacters = state.customCharacters.filter((x) => x.id !== c.id);
                for (const prof of Object.values(state.profiles)) if (prof.character === c.id) prof.character = undefined;
                save();
                syncCharacter(true);
                renderAvatarPanel();
              }, { cls: 'btn small danger' }),
            ),
          ),
        )
      : null,
  );

  // ---- create from photo
  const photoInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', id: 'photoFile' });
  const nameInput = textInput({ placeholder: 'Name, for example “Rosa”' });
  const photoState = rt.photoForm ?? (rt.photoForm = { base: p.id === 'ben' ? 'ben' : 'maria', matchSkin: true, tintHair: true, detail: 1 });
  const progress = h('p', { class: 'note', 'aria-live': 'polite' });
  const preview = h('img', { class: 'preview-img', alt: 'Selected photo', hidden: true });
  photoInput.addEventListener('change', () => {
    const f = photoInput.files?.[0];
    if (!f) return;
    preview.src = URL.createObjectURL(f);
    preview.hidden = false;
  });
  const createBtn = button(
    'Create 3D patient',
    async () => {
      const file = photoInput.files?.[0];
      if (!file) {
        progress.textContent = 'Choose a photo first.';
        return;
      }
      createBtn.disabled = true;
      try {
        const meta = await createPhotoCharacter(file, { base: photoState.base, name: nameInput.querySelector('input')?.value ?? nameInput.value ?? '', options: { matchSkin: photoState.matchSkin, tintHair: photoState.tintHair, detail: photoState.detail } }, (m) => (progress.textContent = m));
        progress.textContent = meta ? `Created “${meta.name}” and set it as ${p.name}’s character.` : 'No face could be built from that photo. Try a clear, front-facing photo with the whole face visible.';
      } catch (err) {
        progress.textContent = `Could not create the character: ${err.message}`;
      } finally {
        createBtn.disabled = false;
      }
    },
    { cls: 'btn small primary' },
  );
  const photoGroup = group(
    'Create a 3D patient from a photo',
    note('The face in the photo is mapped onto a rigged 3D head, so it keeps every expression and the lip sync. Face detection runs locally in this browser; the photo is not uploaded anywhere.'),
    h('div', { class: 'row' }, photoInput, preview),
    h('div', { class: 'grid-2' }, select({ label: 'Base body', options: [['maria', 'Woman (Maria’s body)'], ['ben', 'Man (Ben’s body)']], value: photoState.base, onChange: (v) => (photoState.base = v) }), h('label', { class: 'field' }, h('span', { class: 'label' }, 'Name'), nameInput)),
    check({ label: 'Match skin tone on neck, ears and hands', checked: photoState.matchSkin, onChange: (v) => (photoState.matchSkin = v) }),
    check({ label: 'Recolour hair to match the photo', checked: photoState.tintHair, onChange: (v) => (photoState.tintHair = v) }),
    range({ label: 'Photo detail', min: 0.4, max: 1, step: 0.05, value: photoState.detail, format: pct, onInput: (v) => (photoState.detail = v) }),
    note('Best results: a front-facing, evenly lit photo, neutral expression, eyes open, no glasses. Only use faces you have permission to use.'),
    h('div', { class: 'row' }, createBtn),
    progress,
  );

  // ---- upload GLB
  const glbInput = h('input', { type: 'file', accept: '.glb,model/gltf-binary', id: 'glbFile' });
  const glbStatus = h('p', { class: 'note' });
  glbInput.addEventListener('change', async () => {
    const f = glbInput.files?.[0];
    if (!f) return;
    glbStatus.textContent = 'Loading…';
    try {
      await addGlbCharacter(f);
      glbStatus.textContent = rt.loadedCharacter?.startsWith('glb-') ? `Loaded ${f.name}.` : 'The model could not be loaded.';
    } catch (err) {
      glbStatus.textContent = `Could not load the model: ${err.message}`;
    }
  });
  const glbGroup = group(
    'Use your own 3D model',
    note('A .glb with ARKit blendshape names (jawOpen, mouthSmileLeft …), for example VOICE’s Unity patients exported with UnityGLTF. Morph targets named viseme_aa, viseme_PP … drive lip sync when present; otherwise the ARKit mouth shapes are used.'),
    glbInput,
    glbStatus,
  );

  // ---- expression editor
  const family = avatar3d?.rigFamily ?? 'rocketbox';
  const presets = T3.emotions[family] ?? (T3.emotions[family] = structuredClone(DEFAULT_EXPRESSIONS_3D[family]));
  const editorBody = h('div', { class: 'group', style: 'border:0;padding:0' });
  const renderEditor = () => {
    const preset = presets[rt.editorCode3d] ?? (presets[rt.editorCode3d] = {});
    if (rt.previewing3d) avatar3d?.preview(preset);
    const addSelect = select({
      options: [['', 'Add a shape…'], ...shapeChoices().filter((k) => !(k in preset)).map((k) => [k, prettyShape(k)])],
      value: '',
      onChange: (k) => {
        if (!k) return;
        preset[k] = 0.3;
        applyTuning3d();
        renderEditor();
      },
    });
    editorBody.replaceChildren(
      ...Object.keys(preset).map((k) =>
        h(
          'div',
          { class: 'row' },
          h('div', { style: 'flex:1;min-width:0' }, range({
            label: prettyShape(k),
            min: 0,
            max: 1.5,
            step: 0.05,
            value: preset[k],
            format: (v) => v.toFixed(2),
            onInput: (v) => {
              preset[k] = v;
              applyTuning3d();
              if (rt.previewing3d) avatar3d?.preview(preset);
            },
          })),
          button('Remove', () => {
            delete preset[k];
            applyTuning3d();
            renderEditor();
          }),
        ),
      ),
      Object.keys(preset).length ? null : note('No shapes: this code shows the neutral face.'),
      addSelect,
    );
  };
  rt.editorCode3d ??= 3;
  renderEditor();
  const editorGroup = group(
    'Emotion → face mapping (3D)',
    note(family === 'rocketbox' ? 'Rocketbox presets combine FACS action units (AU) with ARKit shapes; weights above 1.0 exaggerate a shape. Changes apply live.' : 'Presets for this model use ARKit shape names. Changes apply live.'),
    h(
      'div',
      { class: 'row' },
      h('div', { style: 'flex:1' }, select({
        options: EMOTIONS.map((l, i) => [String(i), `${i} · ${l}`]),
        value: String(rt.editorCode3d),
        onChange: (v) => {
          rt.editorCode3d = Number(v);
          renderEditor();
        },
      })),
      button('Reset this code', () => {
        presets[rt.editorCode3d] = structuredClone(DEFAULT_EXPRESSIONS_3D[family][rt.editorCode3d]);
        applyTuning3d();
        renderEditor();
      }),
    ),
    check({
      label: 'Preview on the 3D patient while editing',
      checked: rt.previewing3d,
      onChange: (on) => {
        rt.previewing3d = on;
        avatar3d?.preview(on ? presets[rt.editorCode3d] : null);
      },
    }),
    editorBody,
  );

  return [
    characterGroup,
    photoGroup,
    glbGroup,
    group(
      'Lip sync',
      ...lipSyncControls(),
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Max mouth opening', min: 0.2, max: 1, step: 0.05, value: T3.lipSync.maxOpen, format: pct, onInput: set3('lipSync', 'maxOpen') }),
        range({ label: 'Extra jaw drop', min: 0, max: 1, step: 0.05, value: T3.lipSync.jawBoost, format: pct, onInput: set3('lipSync', 'jawBoost') }),
      ),
      note('Audio-level fallback (used only without the timeline, e.g. the babble test):'),
      range({ label: 'Gain', min: 0.5, max: 5, step: 0.1, value: T3.lipSync.gain, format: (v) => `${v.toFixed(1)}×`, onInput: set3('lipSync', 'gain') }),
      range({ label: 'Noise gate', min: 0, max: 0.08, step: 0.002, value: T3.lipSync.gate, format: (v) => v.toFixed(3), onInput: set3('lipSync', 'gate') }),
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Attack', min: 5, max: 150, step: 5, value: T3.lipSync.attackMs, format: ms, onInput: set3('lipSync', 'attackMs') }),
        range({ label: 'Release', min: 20, max: 400, step: 10, value: T3.lipSync.releaseMs, format: ms, onInput: set3('lipSync', 'releaseMs') }),
      ),
    ),
    group(
      'Expression timing',
      range({ label: 'Global intensity', min: 0, max: 1.5, step: 0.05, value: T3.expression.intensity, format: pct, onInput: set3('expression', 'intensity') }),
      range({ label: 'Transition time', min: 40, max: 1200, step: 20, value: T3.expression.transitionMs, format: ms, onInput: set3('expression', 'transitionMs') }),
      range({ label: 'Hold after turn, then neutral', min: 0, max: 8000, step: 250, value: T3.expression.holdAfterTurnMs, format: (v) => `${(v / 1000).toFixed(2)} s`, onInput: set3('expression', 'holdAfterTurnMs') }),
      range({ label: 'Speech animation (brows and head move with stressed syllables)', min: 0, max: 1.5, step: 0.05, value: T3.expression.speechAnimation, format: pct, onInput: set3('expression', 'speechAnimation') }),
      check({ label: 'Processing look while waiting (brow tension, head tilt, faster blinks)', checked: T3.expression.processing, onChange: set3('expression', 'processing') }),
      range({ label: 'Processing strength', min: 0, max: 1.5, step: 0.05, value: T3.expression.processingStrength, format: pct, onInput: set3('expression', 'processingStrength') }),
    ),
    group(
      'Blinks and gaze',
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Blinks per minute', min: 0, max: 40, step: 1, value: T3.blink.perMinute, onInput: set3('blink', 'perMinute') }),
        range({ label: 'Blink duration', min: 60, max: 400, step: 10, value: T3.blink.durationMs, format: ms, onInput: set3('blink', 'durationMs') }),
      ),
      range({ label: 'Eye contact with the learner', min: 0, max: 1, step: 0.05, value: T3.gaze.eyeContact, format: pct, onInput: set3('gaze', 'eyeContact') }),
    ),
    group(
      'Body motion',
      select({
        label: 'Motion trigger',
        options: [['audio', 'When audio playback starts (VOICE behavior)'], ['immediate', 'As soon as the code arrives']],
        value: T3.motion.trigger,
        onChange: (v) => {
          T3.motion.trigger = v;
          state.tuning.motion.trigger = v; // the session logic reads the trigger from either tuning
          applyTuning3d();
          applyTuning();
        },
      }),
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Amplitude', min: 0, max: 2, step: 0.05, value: T3.motion.amplitude, format: pct, onInput: set3('motion', 'amplitude') }),
        range({ label: 'Speed', min: 0.4, max: 2, step: 0.05, value: T3.motion.speed, format: (v) => `${v.toFixed(2)}×`, onInput: set3('motion', 'speed') }),
      ),
      h(
        'div',
        { class: 'grid-2' },
        range({ label: 'Idle sway', min: 0, max: 2, step: 0.05, value: T3.motion.idleSway, format: pct, onInput: set3('motion', 'idleSway') }),
        range({ label: 'Breathing', min: 0, max: 2, step: 0.05, value: T3.motion.breathing, format: pct, onInput: set3('motion', 'breathing') }),
      ),
      check({ label: 'Back-channel nods while the learner talks', checked: T3.motion.backchannel, onChange: set3('motion', 'backchannel') }),
    ),
    editorGroup,
    group(
      'Tuning presets',
      h(
        'div',
        { class: 'row' },
        button('Export tuning JSON', () => download('avatar3d-tuning.json', JSON.stringify(state.tuning3d, null, 2))),
        importButton('Import tuning JSON', (json) => {
          state.tuning3d = deepMerge(structuredClone(DEFAULT_TUNING_3D), json);
          applyTuning3d();
          renderAvatarPanel();
        }),
        button(
          'Reset all 3D tuning',
          () => {
            state.tuning3d = structuredClone(DEFAULT_TUNING_3D);
            applyTuning3d();
            renderAvatarPanel();
          },
          { cls: 'btn small danger' },
        ),
      ),
    ),
  ];
}

async function loadCustomAvatar(file) {
  const warnings = [];
  if (file.size > 5 * 1024 * 1024) warnings.push('The file is larger than 5 MB.');
  const previewUrl = URL.createObjectURL(file);
  const img = new Image();
  img.src = previewUrl;
  await img.decode();
  const w = img.naturalWidth;
  const hgt = img.naturalHeight;
  if (!(w >= 704 && hgt >= 1280) && !(w >= 1280 && hgt >= 704)) warnings.push(`${w}×${hgt} is below the 704×1280 / 1280×704 minimum.`);
  const ratio = w / hgt;
  if (Math.abs(ratio - 9 / 16) > 0.03 && Math.abs(ratio - 16 / 9) > 0.03) warnings.push('The aspect ratio is not 9:16 or 16:9.');
  let base64;
  if (file.type === 'image/png') {
    base64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  } else {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = hgt;
    canvas.getContext('2d').drawImage(img, 0, 0);
    base64 = canvas.toDataURL('image/png').split(',')[1];
    warnings.push('Converted to PNG.');
    if (base64.length * 0.75 > 5 * 1024 * 1024) warnings.push('The converted PNG is larger than 5 MB.');
  }
  return { base64, width: w, height: hgt, name: file.name, previewUrl, warnings };
}

function updateAvatarStats() {
  const pre = $('avatarStats');
  if (!pre || !rt.video) return;
  const q = rt.video.quality();
  pre.textContent = [
    `codec        ${q.mime || '—'}`,
    `resolution   ${q.width || '?'}×${q.height || '?'}`,
    `voice in MP4 ${q.hasAudio == null ? '?' : q.hasAudio ? 'yes' : 'no (PCM path)'}`,
    `pieces       ${q.pieces} (${q.inits} init) · ${(q.bytes / 1048576).toFixed(2)} MB`,
    `dropped      ${q.dropped} early fragments · ${q.droppedFrames ?? '?'} / ${q.totalFrames ?? '?'} frames`,
    `PCM skipped  ${rt.droppedPcm} chunks`,
  ].join('\n');
}

function renderSessionPanel() {
  const s = state.session;
  const b = rt.config?.backends ?? {};
  const set =
    (key, { rerender = false } = {}) =>
    (v) => {
      s[key] = v;
      save();
      markSetupDirty();
      if (key === 'emitCodes') renderPatientPanel();
      if (rerender) renderSessionPanel();
    };
  const modelIsCustom = !LIVE_MODELS.includes(s.model);
  const setupPre = h('pre', { class: 'code', hidden: true });

  fill($('panel-session'), 
    group(
      'Connection',
      select({
        label: 'Backend',
        options: [
          ['gemini', `Gemini API · API key${b.gemini ? '' : ' (not configured)'}`],
          ['vertex', `Google Cloud Agent Platform${b.vertex ? ` · ${rt.config.vertexLocation}` : ' (not configured)'}`],
        ],
        value: s.backend,
        onChange: (v) => {
          set('backend', { rerender: true })(v);
          renderAvatarPanel();
        },
      }),
      note(
        s.backend === 'vertex'
          ? 'Uses OAuth through the local server (GOOGLE_CLOUD_ACCESS_TOKEN or Application Default Credentials). Required for Gemini Live Avatar video.'
          : 'Uses GEMINI_API_KEY through the local server; the key never reaches the browser. Audio output, so use the 3D or 2D avatar.',
      ),
      keyCheckWidget(s.backend),
      select({
        label: 'Live model',
        options: [...LIVE_MODELS.map((m) => [m, m]), ['__custom', 'Other…']],
        value: modelIsCustom ? '__custom' : s.model,
        onChange: (v) => set('model', { rerender: true })(v === '__custom' ? '' : v),
      }),
      modelIsCustom ? textInput({ label: 'Model id', value: s.model, placeholder: 'gemini-…', onInput: (v) => set('model')(v.trim()) }) : null,
      note('gemini-3.8-live-extended-thinking reasons more deeply before it speaks, which adds latency. On Google Cloud it is in private preview: on 16 October 2026 this lab’s project could not use it in us-central1 or global (“not found or no access”), so use gemini-3.8-live unless your project has been allowlisted.'),
    ),
    group(
      'Turn-taking',
      select({
        label: 'Speech input',
        options: [['auto', 'Automatic voice activity detection'], ['ptt', 'Push-to-talk: hold R, as in the VOICE WebGL template']],
        value: s.vadMode,
        onChange: set('vadMode', { rerender: true }),
      }),
      s.vadMode === 'auto'
        ? [
            h(
              'div',
              { class: 'grid-2' },
              select({
                label: 'Start-of-speech sensitivity',
                options: [['START_SENSITIVITY_UNSPECIFIED', 'Default'], ['START_SENSITIVITY_HIGH', 'High'], ['START_SENSITIVITY_LOW', 'Low']],
                value: s.startSensitivity,
                onChange: set('startSensitivity'),
              }),
              select({
                label: 'End-of-speech sensitivity',
                options: [['END_SENSITIVITY_UNSPECIFIED', 'Default'], ['END_SENSITIVITY_HIGH', 'High'], ['END_SENSITIVITY_LOW', 'Low']],
                value: s.endSensitivity,
                onChange: set('endSensitivity'),
              }),
            ),
            range({ label: 'Prefix padding', min: 0, max: 600, step: 20, value: s.prefixPaddingMs, format: (v) => (v ? `${v} ms` : 'default'), onInput: set('prefixPaddingMs') }),
            range({ label: 'Silence before end of turn', min: 0, max: 3000, step: 50, value: s.silenceDurationMs, format: (v) => (v ? `${v} ms` : 'default'), onInput: set('silenceDurationMs') }),
            note('A longer silence before end of turn gives learners room for the wait time that people with aphasia often need.'),
          ]
        : note('Hold R (or the on-screen button) while you speak. The app sends activityStart and activityEnd and turns off automatic detection.'),
      check({ label: 'Let the learner interrupt the patient (barge-in)', checked: s.bargeIn, onChange: set('bargeIn') }),
      check({ label: 'Close the mic while the patient talks (needed on laptop speakers)', checked: s.speakerSafe, onChange: set('speakerSafe') }),
      note('On speakers the mic hears the patient, and Gemini cuts its own reply short. Untick this only with headphones; then you can interrupt by voice.'),
    ),
    group(
      'Session recording',
      check({ label: 'Record each session: the student’s camera (face and upper body) and both voices', checked: s.record !== false, onChange: set('record') }),
      note('Recording starts when the session connects (a red REC badge shows on the stage) and stops and saves at End session. Both voices are mixed inside the page, so the patient is recorded even with headphones. Videos stay on this computer (recordings/, never committed); reopen them in the Evidence tab.'),
    ),
    group(
      'Real-time feedback for the student',
      check({ label: 'Speaking pace: show “Try speaking a little more slowly” when the student speaks fast', checked: s.coach.pace !== false, onChange: (x) => ((s.coach.pace = x), save(), markSetupDirty()) }),
      select({
        label: 'Prompt when the pace stays at or above',
        options: [['4.2', '4.2 syllables/s: from about 190 words/min (sensitive)'], ['4.6', '4.6 syllables/s: from about 220 words/min (default)'], ['5', '5.0 syllables/s: only very fast speech, about 260 words/min']],
        value: String(s.coach.paceThreshold ?? 4.6),
        onChange: (v) => {
          s.coach.paceThreshold = Number(v);
          save();
          if (rt.paceCoach) rt.paceCoach.threshold = Number(v);
        },
      }),
      check({ label: 'Facial expression: a sample prompt for one movement the camera detects reliably', checked: s.coach.face !== false, onChange: (x) => ((s.coach.face = x), save(), markSetupDirty()) }),
      select({
        label: 'Movement',
        options: Object.entries(FACE_RULES).map(([k, r]) => [k, `${r.label}: “${r.prompt}”`]),
        value: FACE_RULES[s.coach.faceKind] ? s.coach.faceKind : 'smile',
        onChange: (v) => ((s.coach.faceKind = v), save(), markSetupDirty()),
      }),
      note('Both run in this browser: the microphone and camera are analysed on the device and nothing is sent. Pace is syllables per second of the student’s speech, pauses left out (the patient’s voice is not counted). The face is compared with the student’s own neutral face from the first seconds. Every prompt is logged in the Evidence tab.'),
    ),
    group(
      'Student’s movements',
      check({ label: 'Track the student’s movements: where they look, nods and head shakes, leaning in or back, hand gestures, pointing and touching the face', checked: s.coach.movement !== false, onChange: (x) => ((s.coach.movement = x), save(), markSetupDirty()) }),
      check({
        label: 'Show it live on the stage',
        checked: s.coach.movementLive !== false,
        onChange: (x) => {
          s.coach.movementLive = x;
          save();
          if (!x) els.moveChip.hidden = true;
        },
      }),
      note(MOVE_SETTINGS_NOTE),
    ),
    group(
      'Student’s facial expression (emotion estimate)',
      check({ label: 'Estimate the student’s facial expression: neutral, happy, sad, angry, afraid, surprised or disgusted', checked: s.coach.expression !== false, onChange: (x) => ((s.coach.expression = x), save(), markSetupDirty()) }),
      check({
        label: 'Show it live on the stage',
        checked: s.coach.expressionLive !== false,
        onChange: (x) => {
          s.coach.expressionLive = x;
          save();
          if (!x) els.exprChip.hidden = true;
        },
      }),
      note('From the student’s camera, in this browser (nothing is sent): each frame’s facial movements, compared with the student’s own resting face, are scored against the seven expressions. The timeline goes into the Evidence tab and under the saved recording. On labelled video of actors it gets about half of the clips right (happy 91%, disgusted 84%, neutral 67%; sad, afraid and surprised are weak). It estimates what the face shows, not what the student feels: people smile when nervous, and talking moves the mouth.'),
    ),
    group(
      'What the patient senses',
      check({
        label: 'Share the learner’s camera with the model (1 frame per second)',
        checked: s.camera,
        onChange: (on) => {
          s.camera = on;
          save();
          if (rt.active) on ? startCamera() : stopCamera();
        },
      }),
      note('VOICE’s current dialogue path receives text only. Turning this on explores the research question of what changes when the system senses the learner visually. It applies immediately.'),
    ),
    group(
      'Patient behavior',
      check({ label: 'Send VOICE emotion and motion codes through function calling', checked: s.emitCodes, onChange: set('emitCodes') }),
      check({ label: 'Override temperature', checked: s.temperatureOverride, onChange: set('temperatureOverride', { rerender: true }) }),
      s.temperatureOverride ? range({ label: 'Temperature', min: MIN_VOICE_TEMPERATURE, max: MAX_VOICE_TEMPERATURE, step: 0.05, value: voiceTemperature(s.temperature), format: (v) => v.toFixed(2), onInput: set('temperature') }) : null,
      s.temperatureOverride ? note(`Limited to ${MIN_VOICE_TEMPERATURE.toFixed(1)}–${MAX_VOICE_TEMPERATURE.toFixed(1)}. Lower, Gemini's voice turns into a steady “aaah” or goes silent while the transcript continues (0.15 broke 15 of 15 replies, 0.5 broke 13 of 15, 0.7 broke 1 of 15); at 2.0 the words garble.`) : null,
    ),
    group(
      'Setup message',
      note('This is the exact BidiGenerateContent setup the app will send. The server fills in the model path.'),
      h(
        'div',
        { class: 'row' },
        button('Show / refresh setup JSON', () => {
          setupPre.textContent = setupForDisplay();
          setupPre.hidden = false;
        }),
      ),
      setupPre,
    ),
  );
}

function keyCheckWidget(backend) {
  const out = h('div', { class: 'group', style: 'border:0;padding:0;gap:6px' });
  const btn = button('Check API key', async () => {
    btn.disabled = true;
    btn.textContent = 'Checking…';
    try {
      const res = await fetch(`/api/check-key?backend=${backend}`);
      const body = await res.json();
      fill(
        out,
        body.error ? note(body.error, 'danger') : null,
        (body.checks ?? []).map((c) => note(`${c.ok ? '✓' : '✗'} ${c.label}${c.ok ? '' : ` — ${c.reason ?? `HTTP ${c.status}`}${c.project ? ` · project ${c.project}` : ''}`}`, c.ok ? '' : 'danger')),
        body.ok
          ? note(backend === 'vertex' ? 'Agent Platform accepts these credentials.' : 'The key works for the Gemini API.')
          : (body.checks ?? []).some((c) => !c.ok)
            ? h(
                'p',
                { class: 'callout warn' },
                backend === 'vertex'
                  ? 'Agent Platform needs a principal: bind the API key to a service account that has the Vertex AI User (Agent Platform User) role (Credentials → your key), or use an OAuth token. Wait a few minutes after saving.'
                  : 'To fix this in the Google Cloud Console for that project: (1) APIs & Services → Library → enable “Generative Language API”; (2) APIs & Services → Credentials → your key → API restrictions → choose “Don’t restrict key”, or add “Generative Language API”. Or create a fresh key at aistudio.google.com/apikey. Then update .env and restart the server.',
              )
            : null,
        (body.checks ?? []).filter((c) => !c.ok && c.message).map((c) => note(c.message)),
      );
    } catch (err) {
      fill(out, note(`Check failed: ${err.message}`, 'danger'));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Check API key';
    }
  });
  return [h('div', { class: 'row' }, btn), out];
}

function renderTaskPanel() {
  const task = currentTask();
  const T = rt.task;
  const item = T.started ? task.items[T.index] : null;
  const active = rt.active;

  let itemGroup = null;
  if (T.started && task.items.length) {
    const dots = h(
      'div',
      { class: 'item-list' },
      task.items.map((it, i) => h('span', { class: `item-dot ${i < T.index ? 'done' : i === T.index ? 'current' : ''}` }, it.target)),
    );
    if (item) {
      let body;
      if (task.kind === 'naming') {
        body = [
          h('div', { class: 'row' }, h('span', { class: 'big' }, item.emoji), h('div', {}, h('div', { class: 'target' }, item.target))),
          hintBlock(item),
          h(
            'div',
            { class: 'row' },
            button('Show card again', () => {
              if (!(cardMode() && lookAtCard(item, { again: true }))) {
                showStimulus(item, 'naming');
                rt.cardShown = true;
              }
              rt.live?.sendVideoFrame(renderCardJpeg(item));
              evidence.event('stimulus_reshown', { itemId: item.id });
            }, { disabled: !active }),
            button('Hide card', hideStimulus),
          ),
        ];
      } else if (task.kind === 'fluency') {
        const timer = h('span', { class: 'target' }, `${item.seconds} s`);
        const count = h('input', { type: 'number', min: 0, value: '0', style: 'width:90px' });
        body = [
          h('div', { class: 'target' }, item.prompt),
          h('div', { class: 'row' }, button('Start timer', () => startFluencyTimer(item.seconds, timer), { disabled: !active }), timer),
          h('div', { class: 'row' }, h('label', { class: 'field inline' }, h('span', {}, 'Valid items'), count), button('Record count', () => recordOutcome('count', { count: Number(count.value) || 0 }), { disabled: !active })),
        ];
      } else {
        body = [h('div', {}, task.kind === 'completion' ? 'Read aloud:' : 'Ask:'), h('div', { class: 'target' }, item.stem ?? item.prompt), note(`Target: ${item.target}`), hintBlock(item)];
      }
      const cues = T.record?.cues.length ?? 0;
      itemGroup = group(`Item ${T.index + 1} of ${task.items.length}`, h('div', { class: 'item-card' }, body, cues ? note(`${cues} cue${cues > 1 ? 's' : ''} logged for this item`) : null), dots);
    } else {
      itemGroup = group('All items recorded', dots);
    }
  }

  const outcomes =
    T.started && item && task.kind !== 'fluency' && task.kind !== 'conversation'
      ? group('Outcome', h('div', { class: 'chips' }, OUTCOMES.map((o) => h('button', { class: 'chip', type: 'button', disabled: !active, onclick: () => recordOutcome(o.id) }, o.label))))
      : null;

  const recorded = evidence.taskEvidence;
  fill($('panel-task'), 
    studentMode && !active && !T.started ? studentBriefing() : null,
    group(
      studentMode ? `Task: ${task.label}` : 'Task',
      // a student does the assignment's task
      studentMode
        ? null
        : select({
            options: TASKS.map((t) => [t.id, `${t.section === '—' ? '' : `${t.section} · `}${t.label}`]),
            value: state.taskId,
            disabled: T.started,
            onChange: (v) => {
              state.taskId = v;
              save();
              renderTaskPanel();
            },
          }),
      note(task.instructions),
      h(
        'div',
        { class: 'row' },
        button('Begin task', beginTask, { cls: 'btn small', disabled: !active || T.started }),
        button('Complete task', completeTask, { disabled: !active || !T.started }),
      ),
      !active && !studentMode ? note('Start a session to run a task.', 'warn') : null,
    ),
    itemGroup,
    outcomes,
    group(
      'Cues',
      note('Log each cue right after you give it. Cue events are kept separate from dialogue turns and task outcomes.'),
      gesturalSuggestion() ? note(`The camera saw you ${gesturalSuggestion().kind === 'point' ? 'point' : 'gesture'} during this item. If it was a cue, log it: Gestural.`, 'ok') : null,
      h('div', { class: 'chips' }, CUES.map((c) => h('button', { class: `chip${c.id === 'gestural' && gesturalSuggestion() ? ' suggested' : ''}`, type: 'button', disabled: !active, onclick: () => logCue(c) }, c.label))),
    ),
    recorded.length && !studentMode
      ? group(
          'Recorded task evidence',
          h(
            'pre',
            { class: 'log' },
            recorded.map((r) => `${r.section} ${r.target.padEnd(12)} ${String(r.outcome === 'count' ? `${r.count} items` : r.outcome).padEnd(14)} cues:${r.cues.length}${r.hints?.length ? ` hints:${r.hints.length}` : ''}  “${r.patientResponse || '—'}”`).join('\n'),
          ),
        )
      : null,
  );
}

/** The saved session recordings (newest first), each playable here or downloadable. */
function recordingsGroup() {
  if (rt.recordings == null && !rt.recordingsLoading) {
    rt.recordingsLoading = true;
    fetch('/api/recordings', { headers: { 'x-recording-tokens': myRecordingTokens().join(',') } })
      .then((r) => r.json())
      .then((j) => (rt.recordings = j.recordings ?? []))
      .catch(() => (rt.recordings = []))
      .finally(() => {
        rt.recordingsLoading = false;
        if (state.tab === 'evidence') renderEvidencePanel();
      });
  }
  const list = (rt.recordings ?? []).slice(0, 8);
  const player = rt.recordingOpen ? h('video', { src: withKey(rt.recordingOpen), controls: true, preload: 'metadata', style: 'width:100%;border-radius:8px;background:#000;margin-top:6px' }) : null;
  // the student's facial expression along the video (if it was estimated in that session); click to jump there
  const open = player && (rt.recordings ?? []).find((r) => r.file === rt.recordingOpen);
  const strip = open?.meta?.expressions?.length
    ? h('div', { style: 'margin-top:6px' }, h('div', { class: 'k', style: 'font-size:12px;color:var(--muted)' }, `Facial expression (estimate) · mostly ${EXPRESSIONS[open.meta.expressionMain]?.label.toLowerCase() ?? '—'} · click to jump`), expressionTimeline(open.meta.expressions.filter((x) => EXPRESSIONS[x.e]), Math.max(open.seconds || 0, ...open.meta.expressions.map((x) => x.s + x.d)), player))
    : null;
  const moves = open?.meta?.movement;
  const moveStrip = player && moves && (moves.segments?.length || moves.events?.length)
    ? h('div', { style: 'margin-top:8px' }, h('div', { class: 'k', style: 'font-size:12px;color:var(--muted)' }, 'Movements · click to jump'), movementTimeline(moves.segments, moves.events, Math.max(open.seconds || 0, ...moves.segments.map((x) => x.s + x.d), ...moves.events.map((e) => e.s)), player))
    : null;
  return group(
    'Recordings',
    rt.recorder ? note(`Recording now: ${mmss(rt.recorder.seconds)}. It is saved when the session ends.`) : null,
    !list.length ? note(rt.recordings ? 'No recordings yet. Each session is recorded (Session tab → Session recording) and saved here when it ends.' : 'Loading…') : null,
    list.map((r) => {
      const when = new Date(r.startedAt);
      const mb = r.bytes ? `${(r.bytes / 1e6).toFixed(1)} MB` : '';
      const what = [r.meta?.patient, r.meta?.avatarMode, r.meta?.part > 1 ? `part ${r.meta.part}` : null, r.meta?.video === false ? 'voices only' : null].filter(Boolean).join(' · ');
      return h(
        'div',
        { class: 'row', style: 'justify-content:space-between;align-items:center;gap:8px' },
        h('span', {}, `${when.toLocaleDateString()} ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${r.seconds ? mmss(r.seconds) : r.status} · ${mb}${what ? ` · ${what}` : ''}`),
        h(
          'span',
          { class: 'row' },
          button(rt.recordingOpen === r.file ? 'Close' : 'Play', () => {
            rt.recordingOpen = rt.recordingOpen === r.file ? null : r.file;
            renderEvidencePanel();
          }),
          h('a', { href: withKey(r.file), download: '', class: 'btn small' }, 'Download'),
        ),
      );
    }),
    player,
    strip,
    moveStrip,
  );
}

// ---- The student's facial expression (face-emotion.js): Evidence tab and under a saved recording ---------------

const EXPR_NOTE = 'An estimate of what the face shows, from facial movements against the student’s resting face; not of what the student feels.';

/** A band across the time: one coloured piece per expression shown ({ e, s, d } in seconds), with a hover label.
 * With a video, the band follows its playback and a click seeks to that moment. */
function expressionTimeline(segments, totalSeconds, video = null) {
  const pct = (x) => `${Math.min(100, Math.max(0, (x / totalSeconds) * 100)).toFixed(3)}%`;
  const band = h(
    'div',
    { class: `expr-timeline${video ? ' seek' : ''}`, role: 'img', 'aria-label': `Facial expression over ${mmss(totalSeconds)}: ${segments.map((x) => `${EXPRESSIONS[x.e].label.toLowerCase()} from ${mmss(x.s)}`).join(', ')}` },
    segments.map((x) => h('span', { style: `left:${pct(x.s)};width:${pct(x.d)};background:var(--expr-${x.e})`, title: `${mmss(x.s)}–${mmss(x.s + x.d)} · ${EXPRESSIONS[x.e].label}${x.c ? ` (up to ${Math.round(x.c * 100)}%)` : ''}` })),
  );
  if (video) {
    const head = h('span', { class: 'playhead', style: 'left:0' });
    band.append(head);
    video.addEventListener('timeupdate', () => (head.style.left = pct(video.currentTime)));
    band.addEventListener('click', (e) => {
      const r = band.getBoundingClientRect();
      video.currentTime = ((e.clientX - r.left) / r.width) * totalSeconds;
      video.play().catch(() => {});
    });
  }
  return [band, h('div', { class: 'expr-axis' }, h('span', {}, '00:00'), h('span', {}, mmss(totalSeconds)))];
}

/** Share of the tracked time per expression: a bar, and the numbers as a table (every expression, in order). */
function expressionShare(seconds, main) {
  const total = EXPRESSION_KEYS.reduce((a, e) => a + (seconds[e] ?? 0), 0) || 1;
  const pct = (e) => Math.round(((seconds[e] ?? 0) / total) * 100);
  const shown = EXPRESSION_KEYS.filter((e) => seconds[e] > 0);
  return [
    h('div', { class: 'expr-share', 'aria-hidden': 'true' }, shown.map((e) => h('span', { style: `flex:${seconds[e]} 1 0;background:var(--expr-${e})`, title: `${EXPRESSIONS[e].label} · ${pct(e)}% · ${seconds[e].toFixed(0)} s` }))),
    h(
      'div',
      { class: 'expr-legend' },
      EXPRESSION_KEYS.map((e) => [
        h('span', { class: 'dot', style: `background:var(--expr-${e})` }),
        h('span', { class: e === main ? 'main' : '' }, EXPRESSIONS[e].label),
        h('span', { class: 'num' }, `${pct(e)}%`),
        h('span', { class: 'num' }, `${(seconds[e] ?? 0).toFixed(0)} s`),
      ]),
    ),
  ];
}

/** The live estimate during a session, the stored one after it (times in session ms). */
function sessionExpressions() {
  if (!rt.expression) return evidence.expressions;
  const sum = rt.expression.summary();
  const ms = (sec) => Math.max(0, Math.round(sec * 1000 - evidence.t0));
  return { ...sum, segments: sum.segments.map((x) => ({ ...x, start: ms(x.start), end: ms(x.end) })) };
}

function expressionGroup() {
  const title = 'Student’s facial expression (estimate)';
  const ex = sessionExpressions();
  if (!ex) return state.session.coach?.expression === false ? null : group(title, note('Appears here during and after a session with the camera on (Session tab → Student’s facial expression).'));
  if (!ex.trackedSeconds) return group(title, note(rt.expression ? 'Learning the student’s resting face (the first seconds with the face in view)…' : 'The face was not in view long enough to estimate an expression.'));
  const total = Math.max(1, evidence.stats().durationMs, ...ex.segments.map((x) => x.end)) / 1000;
  return group(
    title,
    expressionShare(ex.seconds, ex.main),
    expressionTimeline(ex.segments.map((x) => ({ e: x.emotion, s: x.start / 1000, d: (x.end - x.start) / 1000, c: x.confidence })), total),
    note(`${EXPR_NOTE} Tracked ${mmss(ex.trackedSeconds)} of the session; the label changes only when an expression holds for about a second.`),
  );
}

// ---- The student's movements (movement.js): Evidence tab and under a saved recording -----------------------------

const MOVE_NOTE = 'From the student’s camera, in this browser (nothing is sent), against the student’s own usual position.';
const MOVE_SETTINGS_NOTE = 'From the student’s camera, in this browser (nothing is sent). Where they look and how far they sit are measured against their own usual position (the last minute), so any camera placement works. A nod or head shake is a quick back-and-forth that stands on its own: talking, a slow look down at notes and back, a dip that only half comes back, and smaller movements than about 5° are not counted, and during lively talking only a nod that clearly stands out is. Hands need to be in view: pointing is recognised when the finger is seen from the side or pointing up; pointing straight at the screen also points at the camera, which hides the finger, so it counts as a hand gesture (both suggest the Gestural cue during a naming item). Everything goes into the Evidence tab and under the saved recording.';
const MOVE_STATES = { facing: 'Facing the patient', away: 'Looking away', down: 'Looking down', unseen: 'Not in view', in: 'Leaning in', back: 'Sitting back' };
const MOVE_EVENTS = ['nod', 'shake', 'gesture', 'point', 'touch'];

/** A movement summary with its times in session milliseconds (as the evidence events). */
function movementInSessionTime(sum) {
  const ms = (sec) => Math.max(0, Math.round(sec * 1000 - evidence.t0));
  return {
    ...sum,
    events: sum.events.map((e) => ({ ...e, t: ms(e.t), ...(e.start != null ? { start: ms(e.start) } : {}), ...(e.end != null ? { end: ms(e.end) } : {}) })),
    segments: sum.segments.map((x) => ({ ...x, start: ms(x.start), end: ms(x.end) })),
  };
}

/** The live movements during a session, the stored ones after it (times in session ms). */
function sessionMovements() {
  return rt.movement ? movementInSessionTime(rt.movement.summary()) : evidence.movements;
}

/**
 * The movements along the time: where the student looked (a band), when they leaned in or sat back (a thin band
 * under it) and each movement as a tick; segments [{ k, s, d }] and events [{ k, s }] in seconds. With a video,
 * a playhead follows it and a click seeks there.
 */
function movementTimeline(segments, events, totalSeconds, video = null) {
  const pct = (x) => `${Math.min(100, Math.max(0, (x / totalSeconds) * 100)).toFixed(3)}%`;
  const piece = (x) => h('span', { style: `left:${pct(x.s)};width:${pct(x.d)};background:var(--move-${x.k})`, title: `${mmss(x.s)}–${mmss(x.s + x.d)} · ${MOVE_STATES[x.k]}` });
  const looks = segments.filter((x) => POSTURES[x.k]);
  const leans = segments.filter((x) => x.k === 'in' || x.k === 'back');
  const band = h('div', { class: `expr-timeline move-band${video ? ' seek' : ''}`, role: 'img', 'aria-label': `Where the student looked over ${mmss(totalSeconds)}: ${looks.filter((x) => x.k !== 'facing').map((x) => `${MOVE_STATES[x.k].toLowerCase()} from ${mmss(x.s)} for ${Math.round(x.d)} s`).join(', ') || 'facing the patient throughout'}` }, looks.map(piece));
  const lean = h('div', { class: 'move-lean', 'aria-hidden': 'true' }, leans.map(piece));
  const ticks = h('div', { class: 'move-ticks', role: 'img', 'aria-label': events.length ? `Movements: ${events.map((e) => `${MOVEMENTS[e.k]?.label.toLowerCase()} at ${mmss(e.s)}`).join(', ')}` : 'No movements' }, events.filter((e) => MOVEMENTS[e.k]).map((e) => h('span', { class: `tick ${e.k}`, style: `left:${pct(e.s)}`, title: `${mmss(e.s)} · ${MOVEMENTS[e.k].label}` })));
  if (video) {
    const head = h('span', { class: 'playhead', style: 'left:0' });
    band.append(head);
    video.addEventListener('timeupdate', () => (head.style.left = pct(video.currentTime)));
    for (const el of [band, ticks]) {
      el.style.cursor = 'pointer';
      el.addEventListener('click', (e) => {
        const r = el.getBoundingClientRect();
        video.currentTime = ((e.clientX - r.left) / r.width) * totalSeconds;
        video.play().catch(() => {});
      });
    }
  }
  const shown = [...new Set(looks.map((x) => x.k)), ...new Set(leans.map((x) => x.k))];
  const legend = h(
    'div',
    { class: 'move-key' },
    shown.map((k) => h('span', {}, h('span', { class: 'dot', style: `background:var(--move-${k})` }), MOVE_STATES[k])),
    events.length ? h('span', {}, h('span', { class: 'dot tick-dot' }), `movement (${events.length})`) : null,
  );
  return [band, lean, ticks, h('div', { class: 'expr-axis' }, h('span', {}, '00:00'), h('span', {}, mmss(totalSeconds))), legend];
}

function movementGroup() {
  const title = 'Student’s movements';
  const mv = sessionMovements();
  if (!mv) return state.session.coach?.movement === false ? null : group(title, note('Appears here during and after a session with the camera on (Session tab → Student’s movements).'));
  const tracked = mv.seconds?.tracked ?? 0;
  if (!tracked) return group(title, note(rt.movement ? 'Learning the student’s usual position (the first seconds with the face in view)…' : 'The face was not in view long enough to track movements.'));
  const total = Math.max(1, evidence.stats().durationMs, ...mv.segments.map((x) => x.end)) / 1000;
  const share = (k) => `${Math.round(((mv.seconds[k] ?? 0) / tracked) * 100)}%`;
  const rows = [
    ...['facing', 'away', 'down', 'unseen', 'in', 'back'].map((k) => [h('span', { class: 'dot', style: `background:var(--move-${k})` }), h('span', {}, MOVE_STATES[k]), h('span', { class: 'num' }, share(k)), h('span', { class: 'num' }, `${Math.round(mv.seconds[k] ?? 0)} s`)]),
    ...MOVE_EVENTS.map((k) => [h('span', { class: 'dot tick-dot' }), h('span', {}, `${MOVEMENTS[k].label}s`.replace('Pointings', 'Pointing').replace('Touching faces', 'Touching the face')), h('span', { class: 'num' }, String(mv.counts?.[k] ?? 0)), h('span', { class: 'num' }, '')]),
  ];
  return group(
    title,
    h('div', { class: 'expr-legend move-table' }, rows),
    movementTimeline(mv.segments.map((x) => ({ k: x.kind, s: x.start / 1000, d: (x.end - x.start) / 1000 })), mv.events.map((e) => ({ k: e.kind, s: e.t / 1000 })), total),
    note(`${MOVE_NOTE} Tracked ${mmss(tracked)} of the session.`),
  );
}

/** The share of the tracked time the student faced the patient. */
function facingShare() {
  const mv = sessionMovements();
  return mv?.seconds?.tracked ? `${Math.round((mv.seconds.facing / mv.seconds.tracked) * 100)}%` : '—';
}

/** The median of the student's per-turn speaking pace, in syllables per second of speech. */
function studentPace() {
  const p = evidence.turns.filter((t) => t.role === 'learner' && t.pace).map((t) => t.pace.syllablesPerSecond).sort((a, b) => a - b);
  return p.length ? `${p[p.length >> 1].toFixed(1)} syl/s` : '—';
}

function mainExpression() {
  const ex = sessionExpressions();
  if (!ex?.main || !ex.trackedSeconds) return '—';
  return `${EXPRESSIONS[ex.main].label} ${Math.round((ex.seconds[ex.main] / ex.trackedSeconds) * 100)}%`;
}

function renderEvidencePanel() {
  const st = evidence.stats();
  const fb = evidence.feedback;
  const stat = (k, v) => h('div', { class: 'stat' }, h('div', { class: 'v' }, v), h('div', { class: 'k' }, k));
  const sec = (v) => (v == null ? '—' : `${(v / 1000).toFixed(2)} s`);
  const out = h('div', {});
  const genBtn = button('Generate feedback', () => generateFeedback(genBtn, out), { cls: 'btn small primary', disabled: !evidence.turns.length });

  if (fb) {
    out.append(
      h(
        'div',
        { class: 'feedback-card' },
        h('div', {}, fb.summary),
        (fb.ratings ?? []).map((r) => h('div', { class: 'rating' }, h('span', {}, r.dimension), h('span', { class: 'score' }, r.score), h('span', { class: 'why' }, r.rationale))),
        fb.strengths?.length ? [h('strong', {}, 'Strengths'), h('ul', {}, fb.strengths.map((x) => h('li', {}, x)))] : null,
        fb.suggestions?.length ? [h('strong', {}, 'Try next time'), h('ul', {}, fb.suggestions.map((x) => h('li', {}, x)))] : null,
        fb.notableMoments?.length ? [h('strong', {}, 'Notable moments'), h('ul', {}, fb.notableMoments.map((x) => h('li', {}, `${x.at} · ${x.note}`)))] : null,
        note(`Generated by ${fb.model} · ${new Date(fb.generatedAt).toLocaleTimeString()}`),
      ),
    );
  }

  const events = evidence.events.slice(-150).map((e) => {
    const { t, type, ...rest } = e;
    const detail = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : '';
    return `${fmt(t)}  ${type}${detail}`;
  });

  fill($('panel-evidence'),
    recordingsGroup(),
    movementGroup(),
    expressionGroup(),
    group(
      evidence.session ? `Session ${evidence.session.id.slice(0, 8)}${evidence.active ? ' · live' : ' · ended'}` : 'Session',
      h(
        'div',
        { class: 'stats' },
        stat('Duration', fmt(st.durationMs)),
        stat('Learner / patient turns', `${st.learnerTurns} / ${st.patientTurns}`),
        stat('Mean response latency', sec(st.meanLatencyMs)),
        stat('Median response latency', sec(st.medianLatencyMs)),
        stat('Interruptions', st.interruptions),
        stat('Cues · task items', `${st.cues} · ${st.items}`),
        stat('Student pace (median)', studentPace()),
        stat('Feedback prompts (pace · face)', `${evidence.events.filter((e) => e.type === 'coach_prompt' && e.kind === 'pace').length} · ${evidence.events.filter((e) => e.type === 'coach_prompt' && e.kind === 'face').length}`),
        stat('Facing the patient', facingShare()),
        stat('Facial expression (most of the time)', mainExpression()),
      ),
      note('Latency runs from the end of the learner’s speech (local estimate, or push-to-talk release) to the first audio chunk, or, with Live Avatar, which streams idle video continuously, to the first output transcription. Playback start and end are logged as separate events.'),
      h(
        'div',
        { class: 'row' },
        button('Export evidence JSON', () => download(`evidence-${evidence.session?.id.slice(0, 8) ?? 'empty'}.json`, JSON.stringify(evidence.toJSON(), null, 2)), { disabled: !evidence.session }),
        button('Copy transcript', () => navigator.clipboard?.writeText(evidence.turns.map((t) => `[${fmt(t.startedAt)}] ${t.role === 'learner' ? 'Clinician' : evidence.session?.profile?.name ?? 'Patient'}: ${t.text.trim()}`).join('\n')), { disabled: !evidence.turns.length }),
      ),
    ),
    group(
      'Feedback (exploratory)',
      note(`Sends the transcript, cue events and task outcomes to ${rt.config?.feedbackModel ?? 'the feedback model'}, which rates them on four illustrative dimensions (1–4 or N/A). This is not a VOICE rubric and has not been validated.`),
      h('div', { class: 'row' }, genBtn),
      out,
    ),
    group('Event log', events.length ? h('pre', { class: 'log' }, events.join('\n')) : note('No events yet.')),
  );
}

async function generateFeedback(btn, out) {
  btn.disabled = true;
  btn.textContent = 'Generating…';
  try {
    const res = await fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session: evidence.forFeedback(), backend: evidence.session?.backend }) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    evidence.feedback = { model: body.model, generatedAt: new Date().toISOString(), ...body.feedback };
    renderEvidencePanel();
  } catch (err) {
    out.replaceChildren(note(`Feedback failed: ${err.message}`, 'danger'));
    btn.disabled = false;
    btn.textContent = 'Generate feedback';
  }
}

// ===========================================================================
// Files

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function importButton(label, onJson) {
  const input = h('input', { type: 'file', accept: 'application/json', hidden: true });
  input.addEventListener('change', async () => {
    try {
      onJson(JSON.parse(await input.files[0].text()));
    } catch (err) {
      notice(`Import failed: ${err.message}`, 'warn');
    }
  });
  return h('span', {}, input, button(label, () => input.click()));
}

// ===========================================================================
// Controls, tabs, init

function updateControls() {
  const { active, connecting } = rt;
  els.startBtn.disabled = active || connecting || (studentMode && (!rt.assignment || rt.submitting));
  if (studentMode) for (const b of document.querySelectorAll('.student-nav button')) b.disabled = active || connecting;
  els.startBtn.textContent = connecting ? 'Connecting…' : 'Start session';
  els.stopBtn.disabled = !active && !connecting;
  const ptt = (active || connecting) && rt.sessionVad === 'ptt';
  els.muteBtn.hidden = ptt;
  els.muteBtn.disabled = !active;
  if (!active) {
    els.muteBtn.setAttribute('aria-pressed', 'false');
    els.muteBtn.textContent = 'Mute mic';
  }
  els.pttBtn.hidden = !ptt;
  els.pttBtn.disabled = !active;
  els.textInput.disabled = !active;
  els.sendTextBtn.disabled = !active;
  updateMicLabel();
  if (!$('panel-task').hidden) renderTaskPanel();
}

function selectTab(tab) {
  state.tab = tab;
  save();
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.dataset.panel !== tab;
  if (tab !== 'avatar' && (rt.previewing || rt.previewing3d)) {
    rt.previewing = false;
    rt.previewing3d = false;
    avatar.stopPreview();
  }
  if (tab === 'evidence') {
    if (!rt.recordingsLoading) rt.recordings = null; // fetch the list again: a session may have ended meanwhile
    renderEvidencePanel();
  }
  if (tab === 'task') renderTaskPanel();
  if (tab === 'avatar') renderAvatarPanel();
}

let evidenceRenderTimer = null;
evidence.addEventListener('change', () => {
  if ($('panel-evidence').hidden || evidenceRenderTimer) return;
  evidenceRenderTimer = setTimeout(() => {
    evidenceRenderTimer = null;
    if (!$('panel-evidence').hidden) renderEvidencePanel();
  }, 800);
});

// ===========================================================================
// The student's view (a personal sign-in link from the instructor's class page, classroom.js)

/** Who the student is and what they practise: the instructor's assignments. */
async function loadStudent() {
  $('studentBar').hidden = false;
  try {
    const res = await fetch('/api/me');
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}`);
    rt.student = body.student;
    rt.assignments = body.assignments ?? [];
  } catch (err) {
    return studentBlocked(err.message);
  }
  $('studentName').textContent = rt.student.name;
  if (!rt.assignments.length) return studentBlocked('Your instructor has not set up an assignment yet. Check back later.');
  chooseAssignment(rt.assignments[0].id);
}

/** The assignment's setup: patient, avatar, task and tips, for this page only (never stored in the browser). */
function chooseAssignment(id) {
  const a = rt.assignments.find((x) => x.id === id) ?? rt.assignments[0];
  rt.assignment = a;
  const { profile, avatarMode, taskId, backend, model, coach } = a.setup;
  state.profiles[profile.id] = deepMerge(structuredClone(DEFAULT_PROFILES[profile.id] ?? {}), profile);
  state.profileId = profile.id;
  Object.assign(state.session, { avatarMode, record: true, camera: false, temperatureOverride: false, vadMode: 'auto' });
  if (avatarMode === 'vidu') state.session.stageShape = 'wide'; // the photo of her at the table is landscape
  if (backend && rt.config?.backends?.[backend]) state.session.backend = backend;
  if (model) state.session.model = model;
  // tracked for the instructor and the AI, never shown live: only the tips the instructor chose
  state.session.coach = { ...state.session.coach, pace: coach?.pace !== false, face: coach?.face !== false, expression: true, expressionLive: false, movement: true, movementLive: false };
  state.taskId = TASKS.some((t) => t.id === taskId) ? taskId : 'conversation';
  updateStageName();
  syncCharacter();
  applyStageShape();
  applyAvatarMode();
  renderTaskPanel();
  updateControls();
}

function studentBriefing() {
  const a = rt.assignment;
  if (!a) return null;
  const p = currentProfile();
  const facts = [
    p.age ? `${p.age} years old` : null,
    p.etiology || null,
    p.aphasiaType ? `${p.severity ? `${p.severity} ` : ''}${APHASIA_TYPES[p.aphasiaType]?.label ?? p.aphasiaType} aphasia` : null,
    p.monthsPostOnset ? `${p.monthsPostOnset} months since onset` : null,
  ].filter(Boolean);
  return [
    rt.assignments.length > 1 ? group('Assignment', select({ options: rt.assignments.map((x) => [x.id, x.title]), value: a.id, onChange: chooseAssignment })) : null,
    h('section', { class: 'group brief-head' }, h('h2', { class: 'brief-title' }, a.title), a.instructions ? h('p', { class: 'brief-text' }, a.instructions) : null),
    group(`Your patient: ${p.name}`, facts.length ? h('ul', { class: 'brief-list' }, facts.map((f) => h('li', {}, f))) : null, p.background ? h('p', { class: 'brief-text' }, p.background) : null),
    group(
      'Before you start',
      h(
        'ul',
        { class: 'brief-list' },
        h('li', {}, 'Wear headphones, so the patient does not hear their own voice.'),
        h('li', {}, 'Talk to the patient as you would to a real one: they hear you and answer aloud.'),
        h(
          'li',
          {},
          rt.config?.analysisVideo
            ? 'The session is recorded: your camera and both voices. Google’s Gemini AI analyses the recording to help your instructor, who reviews it. Your feedback and score appear under My grades once your instructor releases them.'
            : 'The session is recorded (your camera and both voices) for your instructor. Google’s Gemini AI reads a written record of it, what was said and notes on your nods, gestures and facial expression, to help your instructor, who reviews it. Your feedback and score appear under My grades once your instructor releases them.',
        ),
      ),
    ),
  ];
}

/** End of a student's session: the record and the recording go to the instructor, then the AI's copy. */
async function submitStudentSession(recordingDone) {
  evidence.end();
  const t0 = evidence.t0;
  const ev = JSON.parse(JSON.stringify(evidence.toJSON()));
  const assignmentId = rt.assignment?.id;
  rt.submitting = true;
  updateControls();
  showSubmit('Saving your session…', 'Please keep this page open for a moment.');
  const rec = await recordingDone;
  const ai = rec?.ai ?? null;
  const body = JSON.stringify({
    assignmentId,
    evidence: ev,
    recording: rec ? { ids: (rec.parts ?? [rec]).map((x) => x.id).filter(Boolean) } : null,
    video: ai ? 'coming' : 'none',
    videoOffsetS: ai?.startedAt ? Math.max(0, (ai.startedAt - t0) / 1000) : 0,
  });
  const send = async () => {
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch('/api/me/submissions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
        const b = await res.json().catch(() => ({}));
        if (res.ok) return b.id;
        lastError = b.error ?? `the server answered ${res.status}`;
        if (res.status < 500) break;
      } catch (err) {
        lastError = err.message;
      }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    throw new Error(lastError);
  };
  let id;
  try {
    id = await send();
  } catch (err) {
    rt.submitting = false;
    updateControls();
    return showSubmit('Your session was not submitted', `${err.message}. Your recording is saved; try submitting again.`, [['Try again', () => submitStudentSession(Promise.resolve(rec))]]);
  }
  if (ai) {
    showSubmit('Saving your session…', 'Sending the recording for analysis.');
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`/api/me/submissions/${id}/video`, { method: 'POST', headers: { 'Content-Type': ai.type || 'video/webm' }, body: ai });
        if (res.ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  rt.submitting = false;
  updateControls();
  showSubmit('Session submitted', 'Your instructor will review it. Your feedback and score will appear under My grades once they release them.', [
    ['Practice again', hideSubmit],
    ['My grades', () => (hideSubmit(), showStudentView('grades'))],
  ]);
}

function showSubmit(title, text, actions = []) {
  $('submitTitle').textContent = title;
  $('submitText').textContent = text;
  const busy = !actions.length;
  $('submitView').dataset.busy = String(busy);
  fill($('submitActions'), ...actions.map(([label, fn], i) => button(label, fn, { cls: `btn${i === actions.length - 1 ? ' primary' : ''}` })));
  $('submitView').hidden = false;
  if (!busy) $('submitActions').querySelector('button:last-child')?.focus();
}
function hideSubmit() {
  $('submitView').hidden = true;
  renderTaskPanel();
}

/** Practice (the patient) or My grades. */
function showStudentView(view) {
  for (const b of document.querySelectorAll('.student-nav button')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  document.querySelector('.layout').hidden = view !== 'practice';
  $('gradesView').hidden = view !== 'grades';
  if (view === 'grades') renderGrades();
}

async function renderGrades() {
  const box = $('gradesView');
  fill(box, h('div', { class: 'grades-inner' }, h('h2', {}, 'My grades'), note('Loading…')));
  let grades = [];
  let outOf = 10;
  try {
    const res = await fetch('/api/me/grades');
    const b = await res.json();
    if (!res.ok) throw new Error(b.error ?? `HTTP ${res.status}`);
    grades = b.grades ?? [];
    outOf = b.outOf ?? outOf;
  } catch (err) {
    return fill(box, h('div', { class: 'grades-inner' }, h('h2', {}, 'My grades'), note(`Your grades could not be loaded: ${err.message}`, 'warn')));
  }
  const when = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  fill(
    box,
    h(
      'div',
      { class: 'grades-inner' },
      h('h2', {}, 'My grades'),
      grades.length
        ? grades.map((g) =>
            h(
              'article',
              { class: `grade-card ${g.status}` },
              h(
                'header',
                {},
                h('div', {}, h('h3', {}, g.assignmentTitle), h('p', { class: 'grade-meta' }, [when(g.submittedAt), g.durationS ? mmss(g.durationS) : null].filter(Boolean).join(' · '))),
                g.status === 'graded'
                  ? h('div', { class: 'grade-score', 'aria-label': `Score ${g.score} out of ${outOf}` }, h('strong', {}, String(g.score)), h('span', {}, ` / ${outOf}`))
                  : h('span', { class: 'grade-pending' }, 'Awaiting review'),
              ),
              g.status === 'graded' && g.feedback ? h('div', { class: 'grade-feedback' }, g.feedback) : null,
            ),
          )
        : note('No sessions yet. Each practice session you finish appears here, and its feedback and score show up once your instructor has reviewed it.'),
    ),
  );
}

/** The link does not work, or there is nothing to practise yet. */
function studentBlocked(message) {
  rt.assignment = null;
  updateControls();
  fill($('panel-task'), group('Practice', note(message, 'warn')));
}

// ---- Messages to and from VOICE when embedded -------------------------------------------------------------------
// To VOICE: { source: 'vovipa', type: 'ready' | 'session_started' | 'feedback_prompt' | 'hint' | 'item_outcome' |
//   'recording_saved' | 'session_ended', … }. From VOICE: { target: 'vovipa', type: 'start' | 'end' | 'task', task }.
// Only the embedding page, and only if it is one of the server's EMBED_ORIGINS.

function embedParent() {
  if (!embedMode || window.parent === window) return null;
  const origin = location.ancestorOrigins?.[0] ?? (document.referrer ? new URL(document.referrer).origin : null);
  return origin && (origin === location.origin || (rt.config?.embedOrigins ?? []).includes(origin)) ? origin : null;
}

function embedPost(type, data = {}) {
  const origin = embedParent();
  if (origin) window.parent.postMessage({ source: 'vovipa', type, ...data }, origin);
}

window.addEventListener('message', (e) => {
  if (!embedMode || e.source !== window.parent || !e.origin || e.origin !== embedParent()) return;
  const m = e.data;
  if (!m || m.target !== 'vovipa') return;
  if (m.type === 'start') startSession();
  else if (m.type === 'end') stopSession();
  else if (m.type === 'task' && TASKS.some((t) => t.id === m.task) && !rt.task.started) {
    state.taskId = m.task;
    save();
    renderTaskPanel();
  }
});

evidence.addEventListener('event', (e) => {
  if (['hint', 'item_outcome'].includes(e.detail.type)) embedPost(e.detail.type, e.detail);
});

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    if (res.status === 401) {
      // a hosted copy opened without its key (…?key=…): say so, instead of blaming a missing API key at Start
      const why = (await res.json().catch(() => ({}))).error;
      rt.config = { backends: { gemini: false, vertex: false }, needsKey: why || true };
      els.keyBadge.textContent = 'Access key needed';
      els.keyBadge.dataset.tone = 'danger';
      notice(why || 'This copy of the lab needs its access key: open it with the full link (…?key=…).', 'danger');
      return;
    }
    rt.config = await res.json();
  } catch {
    rt.config = { backends: { gemini: false, vertex: false } };
    els.keyBadge.textContent = 'Server unreachable';
    els.keyBadge.dataset.tone = 'danger';
    return;
  }
  const b = rt.config.backends;
  els.keyBadge.textContent = b.gemini && b.vertex ? 'API key + Google Cloud' : b.gemini ? 'Gemini API key ready' : b.vertex ? 'Google Cloud ready' : 'No credentials in .env';
  els.keyBadge.dataset.tone = b.gemini || b.vertex ? 'ok' : 'danger';
  if (!b[state.session.backend] && (b.gemini || b.vertex)) {
    state.session.backend = b.gemini ? 'gemini' : 'vertex';
    save();
  }
  if (!b.gemini && !b.vertex) notice('No credentials found. Copy .env.example to .env, set GEMINI_API_KEY, and restart the server (npm start).', 'warn');
}

document.querySelector('.tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('button')?.dataset.tab;
  if (tab) selectTab(tab);
});
els.startBtn.addEventListener('click', startSession);
els.stopBtn.addEventListener('click', stopSession);
els.muteBtn.addEventListener('click', toggleMute);
window.addEventListener('beforeunload', () => rt.live?.close());

// DevTools handle for exploration, e.g. voiceLab.evidence.toJSON() or voiceLab.buildSetup()
window.voiceLab = { state, rt, evidence, avatar, buildSetup, handleMessage, get avatar3d() { return avatar3d; }, createPhotoCharacter, addGlbCharacter, syncCharacter, playSampleSpeech };

updateStageName();
renderPatientPanel();
renderTaskPanel();
renderEvidencePanel();
selectTab(state.tab);
applyStageShape();
applyAvatarMode();
updateControls();
for (const message of startupNotices) notice(message, 'warn');
if (!studentMode && !embedMode) $('classLink').href = keepKeys('/instructor.html');
// a hosted copy opened with the lab link (key= but no staff admin=) cannot manage the class: hide the dead end
if (ACCESS_KEY && !ADMIN_KEY) $('classLink').style.display = 'none';
if (studentMode) {
  for (const b of document.querySelectorAll('.student-nav button')) b.addEventListener('click', () => showStudentView(b.dataset.view));
  updateControls(); // nothing to start until the assignment is loaded
}
loadConfig().then(() => {
  if (studentMode) loadStudent();
  renderSessionPanel();
  renderAvatarPanel();
  embedPost('ready', { patient: currentProfile().name, task: state.taskId, avatarMode: state.session.avatarMode, recording: state.session.record !== false });
});
