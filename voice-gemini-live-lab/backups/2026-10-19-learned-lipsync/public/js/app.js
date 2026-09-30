import { LocalAvatar, DEFAULT_TUNING, DEFAULT_EMOTION_PRESETS, EMOTIONS, MOTIONS, FACE_PARAMS, HAIR_STYLES } from './avatar.js';
import { MicStreamer, PcmPlayer, base64ToBytes, bytesToBase64 } from './audio-io.js';
import { AvatarVideoPlayer, sniffMp4 } from './video-player.js';
import { LiveSession } from './live-session.js';
import { DEFAULT_PROFILES, APHASIA_TYPES, SEVERITIES, VOICES, LANGUAGES, buildSystemPrompt, PATIENT_STATE_TOOL } from './profiles.js';
import { TASKS, CUES, OUTCOMES, itemDirection, renderCardJpeg } from './tasks.js';
import { EvidenceRecorder, fmt } from './evidence.js';
import { Avatar3D, DEFAULT_TUNING_3D, DEFAULT_EXPRESSIONS_3D, CHARACTERS, ARKIT } from './avatar3d.js';
import { characterOptions, loadCharacter, preparePhoto, saveCustomCharacter, deleteCustomCharacter } from './characters.js';
import { LipSyncTimeline } from './lipsync.js';

// ===========================================================================
// State (persisted per browser — a convenience, not evidence storage)

const STORE_KEY = 'voice-live-lab:v1';
const LIVE_MODELS = ['gemini-3.8-live', 'gemini-3.8-live-extended-thinking'];
const VOICE_THRESHOLD = 0.018;

const DEFAULT_SESSION = {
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
  camera: false,
  emitCodes: true,
  temperatureOverride: false,
  temperature: 1,
  framing: { fit: 'cover', zoom: 1, offsetY: 0 },
};

function deepMerge(base, extra) {
  if (!base || typeof base !== 'object' || Array.isArray(base)) return extra ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(extra ?? {})) {
    out[k] = base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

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
    return merged;
  } catch {
    return defaults;
  }
}

const state = loadState();
let saveTimer;
function save() {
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
    'stage', 'localAvatar', 'avatar3d', 'avatarLoading', 'avatarVideo', 'videoPlaceholder', 'stimulus', 'cameraPreview', 'statePill', 'stageName',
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
  const live = mode === 'live';
  els.localAvatar.hidden = mode !== 'local';
  els.avatar3d.hidden = mode !== '3d';
  els.avatarVideo.hidden = !live || !rt.video;
  els.videoPlaceholder.hidden = !live || Boolean(rt.video);
  if (mode === '3d') {
    ensure3d().setVisible(true);
    syncCharacter();
  } else {
    avatar3d?.setVisible(false);
    els.avatarLoading.hidden = true;
  }
  applyFraming();
}

function applyFraming() {
  const f = state.session.framing;
  els.avatarVideo.style.objectFit = f.fit;
  els.avatarVideo.style.transform = `translateY(${f.offsetY}%) scale(${f.zoom})`;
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
      ...(s.temperatureOverride ? { temperature: s.temperature } : {}),
    },
    systemInstruction: { parts: [{ text: buildSystemPrompt(p, { emitCodes: s.emitCodes }) }] },
    realtimeInputConfig: {
      automaticActivityDetection: aad,
      activityHandling: s.bargeIn ? 'START_OF_ACTIVITY_INTERRUPTS' : 'NO_INTERRUPTION',
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    contextWindowCompression: { slidingWindow: {} },
    sessionResumption: {},
  };
  if (s.emitCodes) setup.tools = [{ functionDeclarations: [PATIENT_STATE_TOOL] }];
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

    rt.mic = new MicStreamer({ onChunk: (b64) => rt.live?.sendAudio(b64), onLevel: onMicLevel });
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

    rt.live = new LiveSession({ backend: s.backend });
    rt.live.addEventListener('message', (e) => handleMessage(e.detail));
    rt.live.addEventListener('status', (e) => setConn(e.detail));
    rt.live.addEventListener('closed', (e) => onClosed(e.detail));
    rt.live.addEventListener('resumed', () => {
      evidence.event('session_resumed');
      sys('Session resumed');
    });
    await rt.live.connect(buildSetup());

    rt.active = true;
    els.restartNote.hidden = true;
    clearTranscript();
    evidence.event('setup_complete');
    const presentation = { live: 'Live Avatar video', '3d': `3D patient (${avatarSummary().label ?? 'loading'})`, local: '2D avatar' }[s.avatarMode];
    sys(`Connected · ${s.model} · ${presentation} · voice ${p.voice}`);
    rt.muted = false;
    rt.mic?.setForwarding(s.vadMode === 'auto');
    if (micError) {
      evidence.event('mic_unavailable', { message: micError.message });
      notice(`Microphone unavailable (${micError.name || micError.message}). The session continues with typed input; allow mic access for localhost to speak.`, 'warn');
    }
    if (s.camera) startCamera();
    startTimer();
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
  evidence.end();
  teardown();
  if (wasActive) sys('Session ended');
  renderEvidencePanel();
}

function teardown() {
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
  rt.active = false;
  rt.pttDown = false;
  rt.learnerVoice = false;
  rt.patientSpeaking = false;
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
    notice(`The session was closed by the server (${code}${reason ? `: ${reason}` : ''}).`, code === 1000 ? 'warn' : 'danger');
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

const KNOWN_KEYS = new Set(['setupComplete', 'serverContent', 'toolCall', 'toolCallCancellation', 'goAway', 'sessionResumptionUpdate', 'usageMetadata']);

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
  maybeHoldForTranscript(rt.patientTurn);
  rt.player.enqueue(data, rate);
}

// ---- Turns ----------------------------------------------------------------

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
  bubbles.set(turn, addBubble(turn));
  rt.patientTurn = turn;
  rt.turnDone = false;
  setAwaiting(false);
  if (rt.video) onPatientSpeaking(true);
  return turn;
}

function onPatientText(text) {
  const turn = onPatientOutput();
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
  if (rt.learnerTurn && (!turn || rt.learnerTurn.startedAt <= turn.startedAt)) closedTurns.add(rt.learnerTurn);
  rt.turnDone = true;
  setAwaiting(false);
  if (rt.video && rt.patientSpeaking) onPatientSpeaking(false);
  if (!rt.patientSpeaking) avatar.releaseEmotion();
}

function closeTurns() {
  if (rt.patientTurn) closePatientTurn(false);
  if (rt.learnerTurn) closedTurns.add(rt.learnerTurn);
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
  if (rt.active && rt.sessionVad === 'auto') rt.mic?.setForwarding(micOpen());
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
  const responses = [];
  for (const fc of toolCall.functionCalls ?? []) {
    if (fc.name === PATIENT_STATE_TOOL.name) {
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
  if (turn.role === 'patient' && Number.isFinite(turn.latencyMs)) bits.push(`${(turn.latencyMs / 1000).toFixed(2)} s to respond`);
  if (turn.role === 'patient' && turn.emotionCode != null) bits.push(`E${turn.emotionCode} · M${turn.motionCode}`);
  node._meta.textContent = bits.join(' · ');
  node._text.textContent = turn.text.trim() || '…';
  node.classList.toggle('interrupted', Boolean(turn.interrupted));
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
  return !rt.muted && !(rt.patientSpeaking && (s.speakerSafe || !s.bargeIn));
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
  if (rt.learnerTurn) closedTurns.add(rt.learnerTurn);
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
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } } });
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

function stopCamera() {
  clearInterval(rt.cameraTimer);
  if (rt.camera) evidence.event('camera_off');
  rt.camera?.getTracks().forEach((t) => t.stop());
  rt.camera = null;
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
  rt.live.sendContext(itemDirection(task, item));
  if (task.kind === 'naming') {
    showStimulus(item, 'naming');
    rt.cardShown = true;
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
  evidence.event('item_outcome', { taskId: r.taskId, itemId: r.itemId, outcome, cues: r.cues.length, ...extra });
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
      options: [['3d', '3D patient · audio output'], ['local', '2D tunable avatar · audio output'], ['live', 'Gemini Live Avatar · video output']],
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
      : s.avatarMode === '3d'
        ? h('p', { class: 'callout' }, `Works with the ${backendLabel}. A rigged 3D patient: 52 ARKit blendshapes plus FACS action units for expressions, 15 visemes for lip sync (aligned to the transcript), and head and shoulder motion, all driven by VOICE's 0–9 emotion and motion codes.`)
        : h('p', { class: 'callout' }, `Works with the ${backendLabel}. The model speaks; this avatar takes lip sync from the audio and its transcript, and face and body motion from VOICE's 0–9 emotion and motion codes, sent through function calling.`),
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

  fill($('panel-avatar'), modeGroup, liveGroup, s.avatarMode === 'live' ? null : testGroup, s.avatarMode === '3d' ? render3dGroups() : null, localGroups);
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
      select({ label: 'Framing', options: [['closeup', 'Close-up'], ['bust', 'Head and shoulders'], ['upper', 'Upper body']], value: T3.framing, onChange: set3(null, 'framing') }),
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
      select({
        label: 'Mouth movement',
        options: [
          ['learned', 'Learned from real speakers (GRID videos)'],
          ['visemes', 'The model’s visemes (Rocketbox)'],
        ],
        value: T3.lipSync.mouth,
        onChange: set3('lipSync', 'mouth'),
      }),
      note('“Learned” reproduces how real people’s lips and jaw move around each sound, measured from videos of 4 speakers (GRID corpus, CC BY 4.0) with MediaPipe, on this face’s FACS mouth shapes; the transcript still decides when the lips close (p, b, m) and touch the teeth (f, v). Uploaded GLB models without FACS shapes use visemes.'),
      range({ label: 'Articulation (how much the mouth moves)', min: 0.5, max: 1.6, step: 0.05, value: T3.lipSync.articulation, format: pct, onInput: set3('lipSync', 'articulation') }),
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
      s.temperatureOverride ? range({ label: 'Temperature', min: 0, max: 2, step: 0.05, value: s.temperature, format: (v) => v.toFixed(2), onInput: set('temperature') }) : null,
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
          h('div', { class: 'row' }, h('span', { class: 'big' }, item.emoji), h('div', {}, h('div', { class: 'target' }, item.target), note(`Semantic cue: ${item.semantic}`), note(`Phonemic cue: ${item.phonemic}`))),
          h(
            'div',
            { class: 'row' },
            button('Show card again', () => {
              showStimulus(item, 'naming');
              rt.cardShown = true;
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
        body = [h('div', {}, task.kind === 'completion' ? 'Read aloud:' : 'Ask:'), h('div', { class: 'target' }, item.stem ?? item.prompt), note(`Target: ${item.target}`)];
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
    group(
      'Task',
      select({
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
      !active ? note('Start a session to run a task.', 'warn') : null,
    ),
    itemGroup,
    outcomes,
    group(
      'Cues',
      note('Log each cue right after you give it. Cue events are kept separate from dialogue turns and task outcomes.'),
      h('div', { class: 'chips' }, CUES.map((c) => h('button', { class: 'chip', type: 'button', disabled: !active, onclick: () => logCue(c) }, c.label))),
    ),
    recorded.length
      ? group(
          'Recorded task evidence',
          h(
            'pre',
            { class: 'log' },
            recorded.map((r) => `${r.section} ${r.target.padEnd(12)} ${String(r.outcome === 'count' ? `${r.count} items` : r.outcome).padEnd(14)} cues:${r.cues.length}  “${r.patientResponse || '—'}”`).join('\n'),
          ),
        )
      : null,
  );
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
  els.startBtn.disabled = active || connecting;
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
  if (tab === 'evidence') renderEvidencePanel();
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

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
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
window.voiceLab = { state, rt, evidence, avatar, buildSetup, get avatar3d() { return avatar3d; }, createPhotoCharacter, addGlbCharacter, syncCharacter, playSampleSpeech };

updateStageName();
renderPatientPanel();
renderTaskPanel();
renderEvidencePanel();
selectTab(state.tab);
applyAvatarMode();
updateControls();
loadConfig().then(() => {
  renderSessionPanel();
  renderAvatarPanel();
});
