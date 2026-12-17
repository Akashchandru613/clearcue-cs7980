// VOICE Live Lab — local server.
//
// Serves the browser app and relays the Gemini Live API WebSocket so that
// provider credentials never reach the browser (mirroring VOICE, where the
// browser holds only a session token and the backend talks to providers).
//
//   browser  ──ws──▶  /live?backend=gemini|vertex  ──wss──▶  Gemini Live API
//
// backend=gemini → Gemini Developer API with GEMINI_API_KEY (audio output)
// backend=vertex → Google Cloud Agent Platform with OAuth (Live Avatar video)

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv, format } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';
import { LiveAvatarBridge, listAvatars, getAvatar, getCredits, createImageAvatar, renameAvatar } from './liveavatar.js';
import { ViduBridge, VIDU_MODELS, motorStyle } from './vidu.js';
import { DisclaimerGuard } from './disclaimer-guard.js';
import { recordingsApi } from './recordings.js';
import { classroomApi } from './classroom.js';
import { ANALYSIS_INSTRUCTION, ANALYSIS_SCHEMA, sessionRecord, mockAnalysis } from './analysis.js';
import { voiceTemperature } from './public/js/audio-io.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// ENV_FILE: another .env (the offline tests point it at none, so no real key, Vidu's included, is ever used)
const ENV_FILE = process.env.ENV_FILE ? path.resolve(process.env.ENV_FILE) : path.join(__dirname, '.env');

// Everything the server prints also goes to .cache/server.log (gitignored, local only), so a session
// can be checked afterwards without the terminal it ran in.
const LOG_FILE = path.join(__dirname, '.cache', 'server.log');
try {
  mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  for (const level of ['log', 'warn', 'error']) {
    const print = console[level].bind(console);
    console[level] = (...args) => {
      print(...args);
      try {
        appendFileSync(LOG_FILE, `${new Date().toISOString()} ${format(...args)}\n`);
      } catch {}
    };
  }
} catch {}
try {
  process.loadEnvFile(ENV_FILE);
} catch {
  // No .env file; rely on the real environment.
}

const env = (name, fallback = '') => (process.env[name] ?? '').trim() || fallback;

/** Re-read a credential from .env on each use, so a refreshed token needs no restart. */
async function freshEnv(name) {
  try {
    const values = parseEnv(await readFile(ENV_FILE, 'utf8'));
    if (name in values) return values[name].trim();
  } catch {}
  return env(name);
}

const PORT = Number(env('PORT', '8787'));
// Listening address: 127.0.0.1 on a laptop; HOST=0.0.0.0 in a container (Cloud Run, App Runner…).
const HOST = env('HOST', '127.0.0.1');
// Hosting for VOICE: pages that may embed this one (frame-ancestors), and an access key a public copy needs
// in its link (?key=…), so nobody else can spend the Gemini and Vidu credit behind it.
const EMBED_ORIGINS = env('EMBED_ORIGINS', 'https://www.voice-sim.org https://voice-sim.org').split(/[\s,]+/).filter(Boolean);
const ACCESS_KEY = env('ACCESS_KEY');
// staff only (x-admin-key or ?admin=): every student's recordings, not just the ones the page itself made
const ADMIN_KEY = env('ADMIN_KEY');
const PUBLIC_DIR = path.join(__dirname, 'public');
const GEMINI_API_KEY = env('GEMINI_API_KEY');
const GCP_PROJECT = env('GOOGLE_CLOUD_PROJECT');
const GCP_LOCATION = env('GOOGLE_CLOUD_LOCATION', 'us-central1');
// An Agent Platform API key bound to a service account (plain API keys are rejected there).
const GCP_API_KEY = env('GOOGLE_CLOUD_API_KEY');
const LIVE_MODEL = env('LIVE_MODEL', 'gemini-3.8-live');
const FEEDBACK_MODEL = env('FEEDBACK_MODEL', 'gemini-3.8-flash');
const MODEL_ID_RE = /^[a-z0-9][a-z0-9.-]{2,80}$/;

// GEMINI_LIVE_WS_URL is a development override (e.g. a local mock server).
const GEMINI_LIVE_URL = env(
  'GEMINI_LIVE_WS_URL',
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.fbx': 'application/octet-stream',
  '.task': 'application/octet-stream',
  '.wav': 'audio/wav',
};

// Browser-side libraries served straight from node_modules (no CDN needed).
const VENDOR = {
  '/vendor/three/': path.join(__dirname, 'node_modules', 'three'),
  '/vendor/mediapipe/': path.join(__dirname, 'node_modules', '@mediapipe', 'tasks-vision'),
  '/vendor/livekit-client/': path.join(__dirname, 'node_modules', 'livekit-client'),
};

// ---------------------------------------------------------------------------
// Google Cloud auth (only loaded when the vertex backend is used)

let googleAuth = null;

function vertexHost() {
  return GCP_LOCATION === 'global' ? 'aiplatform.googleapis.com' : `${GCP_LOCATION}-aiplatform.googleapis.com`;
}

async function getVertexToken() {
  const staticToken = await freshEnv('GOOGLE_CLOUD_ACCESS_TOKEN');
  if (staticToken) return staticToken;
  if (!googleAuth) {
    const { GoogleAuth } = await import('google-auth-library');
    googleAuth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  }
  const client = await googleAuth.getClient();
  const { token } = await client.getAccessToken();
  if (!token) throw new Error('Application Default Credentials returned no access token');
  return token;
}

/** Auth headers for Agent Platform: a bound API key if configured, otherwise OAuth. */
async function vertexAuthHeaders() {
  const apiKey = await freshEnv('GOOGLE_CLOUD_API_KEY');
  if (apiKey) return { 'x-goog-api-key': apiKey };
  // User credentials need an explicit quota project for non-project-scoped calls.
  return { Authorization: `Bearer ${await getVertexToken()}`, 'x-goog-user-project': GCP_PROJECT };
}

async function upstreamTarget(backend, modelId) {
  if (backend === 'vertex') {
    if (!GCP_PROJECT) throw new Error('GOOGLE_CLOUD_PROJECT is not set in .env');
    return {
      url: `wss://${vertexHost()}/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent`,
      headers: await vertexAuthHeaders(),
      model: `projects/${GCP_PROJECT}/locations/${GCP_LOCATION}/publishers/google/models/${modelId}`,
    };
  }
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set in .env');
  return {
    url: `${GEMINI_LIVE_URL}?key=${encodeURIComponent(GEMINI_API_KEY)}`,
    headers: {},
    model: `models/${modelId}`,
  };
}

// ---------------------------------------------------------------------------
// API key diagnostics. Live API close reasons are capped at 123 bytes, which
// cuts off Google's permission errors, so we ask the REST API for the full story.

async function checkGeminiKey() {
  const base = 'https://generativelanguage.googleapis.com/v1beta';
  const probes = [
    ['Gemini API enabled for the key’s project', `${base}/models?pageSize=1`],
    [`Key may call ${LIVE_MODEL}`, `${base}/models/${LIVE_MODEL}`],
  ];
  const checks = [];
  for (const [label, url] of probes) {
    try {
      const res = await fetch(url, { headers: { 'x-goog-api-key': GEMINI_API_KEY } });
      const body = await res.json().catch(() => ({}));
      const info = (body.error?.details ?? []).find((d) => d.reason) ?? {};
      checks.push({
        label,
        ok: res.ok,
        status: res.status,
        reason: info.reason ?? body.error?.status ?? null,
        project: info.metadata?.consumer?.replace('projects/', '') ?? null,
        message: body.error?.message ?? null,
      });
    } catch (err) {
      checks.push({ label, ok: false, status: 0, reason: 'NETWORK_ERROR', message: err.message });
    }
  }
  return { ok: checks.every((c) => c.ok), checks };
}

/**
 * Checks Agent Platform credentials with a real Live handshake (setup → setupComplete,
 * no input sent). REST model lookups reject even service-account-bound API keys,
 * so they cannot be used for this check.
 */
async function checkVertexAuth() {
  const usingKey = Boolean(await freshEnv('GOOGLE_CLOUD_API_KEY'));
  const label = `Agent Platform opens a ${LIVE_MODEL} session with ${usingKey ? 'the bound API key' : 'your sign-in (OAuth token)'}`;
  const fail = (reason, message) => ({ ok: false, checks: [{ label, ok: false, status: 0, reason, project: GCP_PROJECT, message }] });
  let target;
  try {
    target = await upstreamTarget('vertex', LIVE_MODEL);
  } catch (err) {
    return fail('AUTH_ERROR', err.message);
  }
  return new Promise((resolve) => {
    const ws = new WebSocket(target.url, { headers: target.headers });
    const timer = setTimeout(() => {
      ws.terminate();
      resolve(fail('TIMEOUT', 'No reply from Agent Platform within 15 s'));
    }, 15000);
    const done = (result) => {
      clearTimeout(timer);
      resolve(result);
    };
    ws.on('open', () => ws.send(JSON.stringify({ setup: { model: target.model, generationConfig: { responseModalities: ['AUDIO'] } } })));
    ws.on('message', (data) => {
      if (/setup_?complete/i.test(data.toString().slice(0, 200))) {
        ws.close(1000);
        done({ ok: true, checks: [{ label, ok: true, status: 200, reason: null, project: GCP_PROJECT, message: null }] });
      }
    });
    ws.on('unexpected-response', (_req, res) => done(fail(`HTTP_${res.statusCode}`, `Handshake rejected with HTTP ${res.statusCode}`)));
    ws.on('close', (code, reason) => done(fail(code === 1008 ? 'PERMISSION_OR_AUTH' : `CLOSED_${code}`, reason.toString())));
    ws.on('error', (err) => done(fail('NETWORK_ERROR', err.message)));
  });
}

/** One-line summary (≤123 bytes) for a WebSocket close reason, or null if the key looks fine. */
async function keyProblemSummary() {
  const { ok, checks } = await checkGeminiKey();
  if (ok) return null;
  for (const c of checks) if (!c.ok) console.warn(`[key-check] ${c.reason}: ${c.message}`);
  const reasons = [...new Set(checks.filter((c) => !c.ok).map((c) => c.reason))].join(' + ');
  const project = checks.find((c) => c.project)?.project;
  return `KEY_CHECK ${reasons}${project ? ` (project ${project})` : ''}`;
}

// ---------------------------------------------------------------------------
// HTTP helpers

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req, limitBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Requests may come from this page itself: on this computer, or wherever the lab is hosted (same origin). */
function isAllowedOrigin(origin, req) {
  if (!origin) return true; // non-browser clients
  try {
    const { hostname, port } = new URL(origin);
    if (['localhost', '127.0.0.1', '[::1]'].includes(hostname) && Number(port || 80) === PORT) return true;
    const host = req?.headers?.host;
    if (!host) return false;
    // behind an HTTPS proxy, it says which protocol the browser used
    const proto = String(req.headers['x-forwarded-proto'] ?? (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim();
    return origin === `${proto}://${host}`;
  } catch {
    return false;
  }
}

/** With ACCESS_KEY set, the API, the live relay and the recordings need it (header or ?key=). */
function hasAccess(req, searchParams) {
  if (!ACCESS_KEY) return true;
  const given = Buffer.from(String(req.headers['x-access-key'] ?? searchParams.get('key') ?? ''));
  const key = Buffer.from(ACCESS_KEY);
  return given.length === key.length && crypto.timingSafeEqual(given, key);
}

async function serveStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    // a malformed escape ("/%E0") threw out of this handler and took the whole server down
    res.writeHead(400).end('Bad request');
    return;
  }
  if (rel === '/') rel = '/index.html';
  let root = PUBLIC_DIR;
  const prefix = Object.keys(VENDOR).find((p) => rel.startsWith(p));
  if (prefix) {
    root = VENDOR[prefix];
    rel = '/' + rel.slice(prefix.length);
  }
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      // the page may be embedded only by VOICE (EMBED_ORIGINS) and itself
      ...(path.extname(file) === '.html' ? { 'Content-Security-Policy': `frame-ancestors 'self' ${EMBED_ORIGINS.join(' ')}` } : {}),
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      // Large immutable assets (libraries, models) can be cached; app code stays fresh.
      'Cache-Control': prefix || rel.startsWith('/models/') ? 'max-age=3600' : 'no-store',
    });
    res.end(data);
  } catch {
    res.writeHead(404).end('Not found');
  }
}

// ---------------------------------------------------------------------------
// Post-session feedback (exploratory; not a VOICE rubric)

const FEEDBACK_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    ratings: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          dimension: { type: 'STRING' },
          score: { type: 'STRING', enum: ['1', '2', '3', '4', 'N/A'] },
          rationale: { type: 'STRING' },
        },
        required: ['dimension', 'score', 'rationale'],
      },
    },
    strengths: { type: 'ARRAY', items: { type: 'STRING' } },
    suggestions: { type: 'ARRAY', items: { type: 'STRING' } },
    notableMoments: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { at: { type: 'STRING' }, note: { type: 'STRING' } },
        required: ['at', 'note'],
      },
    },
  },
  required: ['summary', 'ratings', 'strengths', 'suggestions'],
};

const FEEDBACK_INSTRUCTION = `You are an experienced speech-language pathology clinical educator reviewing a student clinician's practice session with a simulated patient who has aphasia.
Rate the STUDENT CLINICIAN (not the simulated patient) on exactly these four dimensions, each scored 1-4 (1 = needs substantial development, 4 = consistently strong) or "N/A" when the session gives no evidence:
D1 Supportive communication & rapport
D2 Cueing strategy (appropriateness and hierarchy of cues)
D3 Wait time & pacing
D4 Task administration & clarity of instructions
Ground every statement in the transcript and logged events; quote short phrases where useful. Use the "at" field for the session time (mm:ss) of notable moments. Be concise, specific, and constructive.`;

/**
 * Verbatim transcript of a short WAV clip (gemini-3.8-flash), for checking what a patient
 * actually said against its transcript, e.g. the HeyGen avatar's audio.
 */
async function handleTranscribe(req, res) {
  try {
    const { audio } = JSON.parse(await readBody(req, 24 * 1024 * 1024));
    if (!audio) return sendJson(res, 400, { error: 'No audio' });
    if (!GCP_PROJECT) return sendJson(res, 400, { error: 'Transcription uses the Google Cloud backend (GOOGLE_CLOUD_PROJECT)' });
    const url = `https://aiplatform.googleapis.com/v1/projects/${GCP_PROJECT}/locations/global/publishers/google/models/${FEEDBACK_MODEL}:generateContent`;
    const headers = { 'Content-Type': 'application/json', ...(await vertexAuthHeaders()) };
    const request = {
      contents: [{ role: 'user', parts: [
        { inlineData: { mimeType: 'audio/wav', data: audio } },
        { text: 'Transcribe this recording verbatim: every word exactly as spoken, including fillers (uh, um), repeated words, restarts and cut-off fragments. Mark silences longer than one second as [pause] and unintelligible sounds as [sound]. Output only the transcript.' },
      ] }],
      generationConfig: { temperature: 0 },
    };
    const upstream = await fetch(url, { method: 'POST', headers, body: JSON.stringify(request) });
    const json = await upstream.json();
    if (!upstream.ok) return sendJson(res, 502, { error: json.error?.message ?? `HTTP ${upstream.status}` });
    return sendJson(res, 200, { text: (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('').trim() });
  } catch (err) {
    return sendJson(res, 500, { error: err.message });
  }
}

/**
 * One text request to Gemini for a JSON answer: through the Gemini API key, or Google Cloud (Vertex AI, global
 * endpoint: newer text models are not served regionally). backend: the session's ('vertex' or 'gemini').
 * Returns the parsed JSON; throws with .status on an upstream error.
 */
async function generateJson({ system, user, parts = null, schema, backend = null, temperature = undefined, config = {}, timeoutMs = 60_000, onUsage = null }) {
  const request = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: parts ?? [{ text: user }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, ...(temperature != null ? { temperature } : {}), ...config },
  };
  const headers = { 'Content-Type': 'application/json' };
  const useVertex = backend === 'vertex' ? Boolean(GCP_PROJECT) : !GEMINI_API_KEY && Boolean(GCP_PROJECT);
  let url;
  if (GEMINI_API_KEY && !useVertex) {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${FEEDBACK_MODEL}:generateContent`;
    headers['x-goog-api-key'] = GEMINI_API_KEY;
  } else if (useVertex) {
    url = `https://aiplatform.googleapis.com/v1/projects/${GCP_PROJECT}/locations/global/publishers/google/models/${FEEDBACK_MODEL}:generateContent`;
    try {
      Object.assign(headers, await vertexAuthHeaders());
    } catch (err) {
      throw Object.assign(new Error(`Google Cloud auth failed: ${err.message}`), { status: 500 });
    }
  } else throw Object.assign(new Error('No GEMINI_API_KEY or GOOGLE_CLOUD_PROJECT configured'), { status: 400 });
  const upstream = await fetch(url, { method: 'POST', headers, body: JSON.stringify(request), signal: AbortSignal.timeout(timeoutMs) });
  const body = await upstream.json().catch(() => ({}));
  if (!upstream.ok) throw Object.assign(new Error(body.error?.message ?? `HTTP ${upstream.status}`), { status: upstream.status });
  if (onUsage && body.usageMetadata) onUsage(body.usageMetadata);
  const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  if (!text) throw Object.assign(new Error(`no answer (${body.candidates?.[0]?.finishReason ?? body.promptFeedback?.blockReason ?? 'empty response'})`), { status: 502 });
  return JSON.parse(text);
}

// ---------------------------------------------------------------------------
// The patient's comfort: what one thing the student said does to it (public/js/comfort.js scores the session)

export const COMFORT_SIGNALS = {
  good: ['empathy', 'encouragement', 'gives_time', 'acknowledges_competence', 'helpful_cue', 'clear_and_simple', 'checks_understanding', 'respectful_tone'],
  bad: ['rushing', 'impatient', 'speaks_for_her', 'blunt_correction', 'condescending', 'dismissive', 'too_complex', 'jargon', 'talks_about_her'],
};

const COMFORT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    impact: { type: 'INTEGER', description: '-2 clearly uncomfortable … 0 neutral … +2 clearly comforting' },
    signals: { type: 'ARRAY', items: { type: 'STRING', enum: [...COMFORT_SIGNALS.good, ...COMFORT_SIGNALS.bad] } },
    why: { type: 'STRING', description: 'One short sentence, at most 18 words' },
    better: { type: 'STRING', description: 'Only when impact < 0: a warmer way to say the same thing, at most 15 words; else empty' },
  },
  required: ['impact', 'signals', 'why', 'better'],
};

const COMFORT_INSTRUCTION = `You judge one thing a student clinician said to a patient with aphasia in a speech-language therapy simulation: what it does to the patient's comfort. The patient is an older adult after a stroke. They understand most of what is said but struggle to find and say words, and they easily feel rushed, talked down to or embarrassed.

Judge the student's words, using the patient's line before them only as context. Give:
- impact: +2 clearly comforting (acknowledges the patient's feelings or effort, encourages, offers time, in a natural, respectful adult tone); +1 supportive (kind, clear, patient); 0 neutral (a plain question, instruction or therapy cue said respectfully: most therapy talk is 0); -1 mildly uncomfortable (a little rushed, blunt, too complex, or skipping over the patient's difficulty); -2 clearly uncomfortable (impatient, dismissive, condescending or baby talk, a harsh correction, mocking or blaming).
- signals: every one that applies.
- why: one short sentence naming what in the words matters.
- better: only when impact is below 0, a short, warmer way to say the same thing, in the student's own voice; otherwise an empty string.

Guidance, from Supported Conversation for Adults with Aphasia (Kagan): acknowledge competence, meaning speak to the patient as a capable adult, show you know they know what they want to say, and give them time; reveal competence, meaning short clear sentences, one question at a time, and cues that help find the word.
- Therapy cues (semantic, "you use it when it rains"; phonemic, "it starts with um…"; a sentence to complete) are good practice: 0 or +1 (helpful_cue).
- A gentle correction ("not quite, it's something you…") is fine: 0 or +1. A bare "No. Wrong." is -2 (blunt_correction).
- Saying the word as a model after the patient has really tried is normal therapy (0). Saying it or finishing their sentence before they have had a chance, or answering for them, is speaks_for_her (-1).
- Praise should be specific and adult ("you got it, umbrella!": +1 or +2). Exaggerated praise for something trivial, pet names or a sing-song tone ("good girl!", "yaaay, so clever") is condescending (-1 or -2).
- "Take your time", "I know you know it", "that's hard, isn't it" are gives_time, acknowledges_competence and empathy: +2.
- "Come on", "hurry", "quickly", "we don't have all day", sighing words like "again?" are rushing or impatient.
- Talking about the patient as if they were not there ("she can't say it") is talks_about_her.
- Do not penalise short answers, small talk, accents or speech-recognition errors (the words are transcribed and may be garbled): judge what the student meant.`;

async function handleComfortTurn(req, res) {
  let p;
  try {
    p = JSON.parse(await readBody(req, 16 * 1024));
  } catch (err) {
    return sendJson(res, err.status ?? 400, { error: err.status ? err.message : 'Invalid JSON body' });
  }
  const text = String(p.text ?? '').trim().slice(0, 1000);
  if (!text) return sendJson(res, 400, { error: 'No text' });
  const before = String(p.before ?? '').trim().slice(0, 600);
  const task = p.task ? String(p.task).slice(0, 200) : '';
  const user = [
    before ? `The patient just said: "${before}"` : 'The student speaks first (nothing from the patient before).',
    task ? `Therapy context: ${task}.` : '',
    Number.isFinite(p.waitedMs) ? `The student started speaking ${(p.waitedMs / 1000).toFixed(1)} s after the patient stopped.` : '',
    p.interrupted ? 'The student started speaking while the patient was still talking.' : '',
    `The student said: "${text}"`,
  ].filter(Boolean).join('\n');
  // tests (tests/e2e): a fixed answer without calling Gemini
  if (env('COMFORT_MOCK') === '1') {
    const bad = /\b(hurry|come on|quick|wrong|no no|good girl)\b/i.test(text);
    const good = /\b(take your time|well done|you got it|that's hard|i know you)\b/i.test(text);
    return sendJson(res, 200, { model: 'mock', impact: bad ? -2 : good ? 2 : 0, signals: bad ? ['rushing'] : good ? ['gives_time'] : [], why: 'mock', better: bad ? 'Take your time.' : '' });
  }
  try {
    const r = await generateJson({ system: COMFORT_INSTRUCTION, user, schema: COMFORT_SCHEMA, backend: p.backend, temperature: 0 });
    const known = new Set([...COMFORT_SIGNALS.good, ...COMFORT_SIGNALS.bad]);
    const impact = Math.max(-2, Math.min(2, Math.round(Number(r.impact) || 0)));
    return sendJson(res, 200, {
      model: FEEDBACK_MODEL,
      impact,
      signals: [...new Set((r.signals ?? []).filter((x) => known.has(x)))],
      why: String(r.why ?? '').slice(0, 200),
      better: impact < 0 ? String(r.better ?? '').slice(0, 160) : '',
    });
  } catch (err) {
    return sendJson(res, err.status && err.status < 600 ? err.status : 502, { error: `Comfort check failed: ${err.message}` });
  }
}

// ---------------------------------------------------------------------------
// The AI's analysis of a graded student session (classroom.js): Gemini reads the session as one detailed record
// (analysis.js: what was said and when, the silences, the student's nods, gestures, gaze, posture and facial
// expression, cues and outcomes) and scores the student clinician on the rubric (public/js/rubric.js) for the
// instructor, who decides the final grade. ANALYSIS_VIDEO=1 also sends the session's small video copy (the page
// records one only then; about 4 times the cost). ANALYSIS_MOCK=1: a fixed answer, no request (tests).

const ANALYSIS_VIDEO = env('ANALYSIS_VIDEO') === '1';
// The video goes inline (base64, a third larger): Google takes about 20 MB in one request. The page's copy is about
// 0.7 MB a minute, so this is roughly a 20-minute session; a longer one is analysed from the record alone.
const ANALYSIS_MAX_VIDEO = 14 * 1024 * 1024;

/** classroom.js calls this for each submission: the record (and the video copy, with ANALYSIS_VIDEO) → rubric scores. */
async function analyzeSession({ submission, videoPath, videoMime }) {
  const record = sessionRecord(submission);
  let video = null;
  let videoNote = null;
  if (ANALYSIS_VIDEO && videoPath) {
    try {
      const buf = await readFile(videoPath);
      if (buf.length > ANALYSIS_MAX_VIDEO) videoNote = `The video copy (${(buf.length / 1e6).toFixed(1)} MB) is too long to send in one request; analysed from the record only.`;
      else video = { mimeType: /mp4/.test(videoMime ?? '') ? 'video/mp4' : 'video/webm', data: buf.toString('base64') };
    } catch (err) {
      videoNote = `The video copy could not be read (${err.message}).`;
    }
  }
  if (env('ANALYSIS_MOCK') === '1') return { model: 'mock', usedVideo: Boolean(video), videoNote, input: record, analysis: mockAnalysis(submission, Boolean(video)) };
  const backend = submission.evidence?.session?.backend ?? null;
  // tokens used, for the cost (thinking counts as output)
  let usage = null;
  const onUsage = (u) => {
    usage = { input: u.promptTokenCount ?? null, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), thinking: u.thoughtsTokenCount ?? 0, total: u.totalTokenCount ?? null };
    console.log(`[class] analysis tokens: ${usage.input} in, ${usage.output} out (${usage.thinking} of them thinking)`);
  };
  const ask = (withVideo) =>
    generateJson({
      system: ANALYSIS_INSTRUCTION,
      parts: [...(withVideo ? [{ inlineData: video }, { text: 'The video above is the session (the student\'s camera, with both voices).' }] : []), { text: record }],
      schema: ANALYSIS_SCHEMA,
      backend,
      config: withVideo ? { mediaResolution: 'MEDIA_RESOLUTION_LOW' } : {},
      timeoutMs: withVideo ? 300_000 : 120_000,
      onUsage,
    });
  if (video) {
    try {
      const analysis = await ask(true);
      return { model: FEEDBACK_MODEL, usedVideo: true, videoNote, input: record, usage, analysis };
    } catch (err) {
      console.warn(`[class] analysis with video failed (${err.message}); trying without it`);
      videoNote = `The model could not take the video (${String(err.message).slice(0, 200)}); analysed from the record only.`;
    }
  }
  const analysis = await ask(false);
  return { model: FEEDBACK_MODEL, usedVideo: false, videoNote, input: record, usage, analysis };
}

async function handleFeedback(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req, 2 * 1024 * 1024));
  } catch (err) {
    return sendJson(res, err.status ?? 400, { error: err.status ? err.message : 'Invalid JSON body' });
  }

  const request = {
    systemInstruction: { parts: [{ text: FEEDBACK_INSTRUCTION }] },
    contents: [{ role: 'user', parts: [{ text: `Session record (JSON):\n${JSON.stringify(payload.session ?? payload)}` }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: FEEDBACK_SCHEMA },
  };

  let url;
  const headers = { 'Content-Type': 'application/json' };
  // Use the same backend the session used; otherwise prefer the Gemini API key.
  const useVertex = payload.backend === 'vertex' ? Boolean(GCP_PROJECT) : !GEMINI_API_KEY && Boolean(GCP_PROJECT);
  if (GEMINI_API_KEY && !useVertex) {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${FEEDBACK_MODEL}:generateContent`;
    headers['x-goog-api-key'] = GEMINI_API_KEY;
  } else if (useVertex) {
    // Newer text models (e.g. gemini-3.8-flash) are served from the global endpoint,
    // not us-central1 (verified: regional → 404, global → 200).
    url = `https://aiplatform.googleapis.com/v1/projects/${GCP_PROJECT}/locations/global/publishers/google/models/${FEEDBACK_MODEL}:generateContent`;
    try {
      Object.assign(headers, await vertexAuthHeaders());
    } catch (err) {
      return sendJson(res, 500, { error: `Google Cloud auth failed: ${err.message}` });
    }
  } else {
    return sendJson(res, 400, { error: 'No GEMINI_API_KEY or GOOGLE_CLOUD_PROJECT configured' });
  }

  try {
    const upstream = await fetch(url, { method: 'POST', headers, body: JSON.stringify(request) });
    const body = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return sendJson(res, upstream.status, { error: body.error?.message ?? `HTTP ${upstream.status}` });
    }
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    sendJson(res, 200, { model: FEEDBACK_MODEL, feedback: JSON.parse(text) });
  } catch (err) {
    sendJson(res, 502, { error: `Feedback request failed: ${err.message}` });
  }
}

// ---------------------------------------------------------------------------
// Live API relay

const VALID_CLOSE = (code) => (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code <= 4999);

function truncateReason(reason) {
  let text = String(reason ?? '');
  while (Buffer.byteLength(text) > 123) text = text.slice(0, -1);
  return text;
}

/**
 * Debug recorder (LIVE_DEBUG_DIR=path): saves what the learner sent and each reply's
 * audio as WAV files, and logs each reply's audio length next to its transcript.
 */
function liveRecorder(tag) {
  const dir = process.env.LIVE_DEBUG_DIR;
  if (!dir) return null;
  const id = new Date().toISOString().replace(/[:.]/g, '-');
  mkdirSync(dir, { recursive: true });
  const wav = (file, chunks, rate) => {
    const pcm = Buffer.concat(chunks);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
    h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    writeFileSync(path.join(dir, file), Buffer.concat([h, pcm]));
  };
  const mic = [];
  const sent = {};
  const got = {};
  const count = (m, into) => {
    for (const [k, v] of Object.entries(m)) {
      const key = k === 'realtimeInput' || k === 'serverContent' ? `${k}.${Object.keys(v ?? {}).join('+')}` : k;
      into[key] = (into[key] ?? 0) + 1;
    }
  };
  let turn = { n: 1, audio: [], rate: 24000, text: '', heard: '', chunks: 0 };
  const finish = (how) => {
    if (!turn.audio.length && !turn.text) return;
    const secs = Buffer.concat(turn.audio).length / 2 / turn.rate;
    wav(`${id}-reply${turn.n}.wav`, turn.audio, turn.rate);
    console.log(tag, `reply ${turn.n} (${how}): ${secs.toFixed(1)} s audio in ${turn.chunks} chunks at ${turn.rate} Hz; heard "${turn.heard.trim()}"; said "${turn.text.trim()}"`);
    turn = { n: turn.n + 1, audio: [], rate: 24000, text: '', heard: '', chunks: 0 };
  };
  return {
    setup(setup) {
      const prompt = setup.systemInstruction?.parts?.map((p) => p.text ?? '').join('') ?? '';
      const { systemInstruction, ...rest } = setup;
      const hash = crypto.createHash('sha1').update(prompt).digest('hex').slice(0, 10);
      console.log(tag, `setup ${JSON.stringify(rest)} prompt ${prompt.length} chars sha1 ${hash}`);
      writeFileSync(path.join(dir, `${id}-setup.json`), JSON.stringify(setup, null, 1));
    },
    fromClient(text) {
      try {
        const m = JSON.parse(text);
        count(m, sent);
        const a = m.realtimeInput?.audio;
        if (a?.data) mic.push(Buffer.from(a.data, 'base64'));
        if (m.realtimeInput?.audio?.mimeType && !sent.mime) sent.mime = m.realtimeInput.audio.mimeType;
      } catch {}
    },
    fromModel(text) {
      let m;
      try { m = JSON.parse(text); } catch { return; }
      count(m, got);
      const sc = m.serverContent;
      if (!sc) return;
      if (sc.inputTranscription?.text) turn.heard += sc.inputTranscription.text;
      for (const part of sc.modelTurn?.parts ?? []) {
        const d = part.inlineData;
        if (d?.data && /^audio\//.test(d.mimeType ?? '')) {
          turn.rate = Number(/rate=(\d+)/.exec(d.mimeType)?.[1]) || 24000;
          turn.audio.push(Buffer.from(d.data, 'base64'));
          turn.chunks++;
        }
      }
      if (sc.outputTranscription?.text) turn.text += sc.outputTranscription.text;
      if (sc.interrupted) finish('interrupted');
      else if (sc.turnComplete) finish('complete');
    },
    close() {
      finish('closed');
      console.log(tag, `client sent ${JSON.stringify(sent)}; Gemini sent ${JSON.stringify(got)}`);
      if (mic.length) wav(`${id}-learner.wav`, mic, 16000);
    },
  };
}

// ---------------------------------------------------------------------------
// HeyGen LiveAvatar sessions (liveavatar.js), created by the page before it connects to
// Gemini; the /live relay then mirrors Gemini's audio into the one named in ?liveavatar=.

const avatarSessions = new Map();

async function liveAvatarKey() {
  const key = await freshEnv('LIVEAVATAR_API_KEY');
  if (!key) throw Object.assign(new Error('LIVEAVATAR_API_KEY is not set in .env (get one at app.liveavatar.com/developers)'), { status: 400 });
  return key;
}

async function handleLiveAvatarApi(req, res, pathname) {
  try {
    if (req.method === 'GET' && pathname === '/api/liveavatar/avatars') return sendJson(res, 200, await listAvatars(await liveAvatarKey()));
    if (req.method === 'GET' && pathname === '/api/liveavatar/credits') return sendJson(res, 200, await getCredits(await liveAvatarKey()));
    if (req.method === 'GET' && pathname === '/api/liveavatar/avatar') {
      const id = new URL(req.url, 'http://localhost').searchParams.get('id');
      return sendJson(res, 200, await getAvatar(await liveAvatarKey(), id));
    }
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
    if (!isAllowedOrigin(req.headers.origin, req)) return sendJson(res, 403, { error: 'Forbidden origin' });
    const body = JSON.parse((await readBody(req, 16 * 1024 * 1024)) || '{}');
    if (pathname === '/api/liveavatar/image-avatar') {
      // a photo from the page, or one of the reference photos kept in assets/
      // LiveAvatar wants ≥1080p, 9:16 or 16:9, head and shoulders, centred
      const reference = { maria: 'assets/maria-reference/liveavatar-9x16.jpg' }[body.reference];
      const bytes = reference ? await readFile(path.join(__dirname, reference)) : Buffer.from(String(body.imageBase64 ?? ''), 'base64');
      if (!bytes.length) return sendJson(res, 400, { error: 'No image' });
      const mime = reference ? 'image/jpeg' : body.mime || 'image/jpeg';
      const key = await liveAvatarKey();
      let avatar = await createImageAvatar(key, bytes, mime, body.resolution === 720 ? 720 : 1080);
      if (body.name) avatar = await renameAvatar(key, avatar.id, String(body.name).slice(0, 80)).catch(() => avatar);
      console.log(`[liveavatar] image avatar ${avatar.id} created (${avatar.status})`);
      return sendJson(res, 200, avatar);
    }
    if (pathname === '/api/liveavatar/session') {
      // the patient's word-finding pauses, lengthened before the avatar speaks them (profile pacing; bounded here)
      const p = body.pacing, num = (v, lo, hi) => Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : null;
      const pacing = p && Array.isArray(p.stretch) && num(p.stretch[0], 1, 4) && num(p.stretch[1], 1, 4)
        ? { stretch: [num(p.stretch[0], 1, 4), Math.max(num(p.stretch[0], 1, 4), num(p.stretch[1], 1, 4))], maxPauseS: num(p.maxPauseS, 0.5, 3.5) ?? 2.2 } : null;
      const bridge = new LiveAvatarBridge({ apiKey: await liveAvatarKey(), log: (m) => console.log('[liveavatar]', m), pacing });
      if (pacing) console.log('[liveavatar]', `pauses lengthened ${pacing.stretch.join('-')}x, at most ${pacing.maxPauseS} s`);
      const info = await bridge.start({ avatarId: body.avatarId, sandbox: Boolean(body.sandbox), quality: ['very_high', 'high', 'medium', 'low'].includes(body.quality) ? body.quality : 'high' });
      const id = crypto.randomUUID();
      avatarSessions.set(id, bridge);
      bridge.idleTimer = setTimeout(() => stopAvatarSession(id, 'USER_DISCONNECTED'), 120_000); // until a /live connection uses it
      return sendJson(res, 200, { id, ...info });
    }
    if (pathname === '/api/liveavatar/session/stop') {
      await stopAvatarSession(String(body.id ?? ''));
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    console.warn('[liveavatar]', err.message);
    return sendJson(res, err.status ?? 502, { error: err.message });
  }
}

// ---------------------------------------------------------------------------
// Vidu S2-Avatar, Component Edition (vidu.js): the same role as HeyGen's LITE mode, kept in the
// same session map, so the /live relay mirrors Gemini's audio into whichever avatar ?liveavatar= names.

/** A reply the avatar bridge cut (steady tone or very long hiss): saved whole in .cache/cut-replies/ to check what it was. */
function saveCutReply({ kind, cutAtS, pcm, transcript }) {
  const dir = path.join(__dirname, '.cache', 'cut-replies');
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}`;
  mkdirSync(dir, { recursive: true });
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  writeFileSync(path.join(dir, `${name}.wav`), Buffer.concat([h, pcm]));
  writeFileSync(path.join(dir, `${name}.txt`), `${kind}, cut at ${cutAtS.toFixed(1)} s of ${(pcm.length / 48000).toFixed(1)} s\ntranscript: ${transcript}\n`);
  console.log('[vidu]', `saved the cut reply (${kind}, ${(pcm.length / 48000).toFixed(1)} s) to .cache/cut-replies/${name}.wav`);
}

/**
 * The objects on the table in a patient picture, for Vidu mode: Gemini (vision) names each separate object,
 * describes it, and gives its box (0-1000, [ymin, xmin, ymax, xmax]). The page cuts each one out of the
 * picture, so when the patient picks up "the paper cup", Vidu gets that exact cup as its reference.
 */
const SCENE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    objects: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING', description: 'Short everyday name, 1-3 words, lower case, unique in the list (e.g. "paper cup", "tissue box", "pen")' },
          description: { type: 'STRING', description: 'What it looks like: colour, material, kind (e.g. "a brown paper coffee cup")' },
          pickable: { type: 'BOOLEAN', description: 'Could a seated person pick it up with one hand' },
          relation: { type: 'STRING', description: 'Where it is relative to the other objects, in a few words, without left or right (e.g. "lying on the clipboard", "between the stethoscope and the brochure", "behind the folder"); empty if alone' },
          box_2d: { type: 'ARRAY', items: { type: 'INTEGER' }, description: '[ymin, xmin, ymax, xmax], normalised 0-1000' },
        },
        required: ['name', 'description', 'pickable', 'box_2d'],
      },
    },
  },
  required: ['objects'],
};

async function findSceneObjects(imageDataUri) {
  const m = /^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/.exec(imageDataUri ?? '');
  if (!m) throw Object.assign(new Error('Send the picture as a base64 data URI'), { status: 400 });
  if (!GCP_PROJECT) throw Object.assign(new Error('Finding objects uses the Google Cloud backend (GOOGLE_CLOUD_PROJECT)'), { status: 400 });
  const url = `https://aiplatform.googleapis.com/v1/projects/${GCP_PROJECT}/locations/global/publishers/google/models/${FEEDBACK_MODEL}:generateContent`;
  const request = {
    contents: [{ role: 'user', parts: [
      { inlineData: { mimeType: m[1], data: m[2] } },
      { text: 'This picture shows a patient at a table. List every separate object that is on the table or in the patient\'s hands: not the table, the chair, the walls, the patient or the patient\'s clothes. One entry per object (two pens are two entries, named "pen" and "second pen"). Give each a short everyday name, a short visual description, whether one hand could pick it up, and its bounding box.' },
    ] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: SCENE_SCHEMA, temperature: 0 },
  };
  const upstream = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await vertexAuthHeaders()) }, body: JSON.stringify(request) });
  const body = await upstream.json().catch(() => ({}));
  if (!upstream.ok) throw Object.assign(new Error(body.error?.message ?? `HTTP ${upstream.status}`), { status: 502 });
  const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '{}';
  const seen = new Set();
  return (JSON.parse(text).objects ?? [])
    .filter((o) => Array.isArray(o.box_2d) && o.box_2d.length === 4 && o.name)
    .map((o) => {
      let name = String(o.name).toLowerCase().trim().slice(0, 40);
      for (let n = 2; seen.has(name); n++) name = `${String(o.name).toLowerCase().trim()} ${n}`;
      seen.add(name);
      const [ymin, xmin, ymax, xmax] = o.box_2d.map((v) => Math.min(1000, Math.max(0, Number(v) || 0)));
      return { name, description: String(o.description ?? '').slice(0, 160), relation: String(o.relation ?? '').replace(/\b(left|right)\b/gi, '').replace(/\s+/g, ' ').trim().slice(0, 120), pickable: o.pickable !== false, box: { ymin, xmin, ymax, xmax } };
    })
    .filter((o) => o.box.xmax > o.box.xmin && o.box.ymax > o.box.ymin);
}

async function viduKey() {
  const key = await freshEnv('VIDU_API_KEY');
  if (!key) throw Object.assign(new Error('VIDU_API_KEY is not set in .env (create a key at platform.vidu.com/api-keys)'), { status: 400 });
  return key;
}

// Maria's and Ben's default photos for Vidu: seated at the therapy table with the naming task's picture card standing in
// front of her, and its objects (written from the photo; the page uses them when no photo of hers is uploaded)
const VIDU_REFERENCE_IMAGES = { maria: 'assets/maria-reference/vidu-table-card.jpg', ben: 'assets/ben-reference/vidu-table-card.jpg' };
const VIDU_REFERENCE_SCENES = { maria: 'assets/maria-reference/vidu-table-card.scene.json', ben: 'assets/ben-reference/vidu-table-card.scene.json' };
const VIDU_IMAGE_RE = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/;

async function handleViduApi(req, res, pathname) {
  try {
    // the reference photo itself, shown in the Developer tab and on the stage before a session
    const ref = /^\/api\/vidu\/reference\/(\w+)$/.exec(pathname);
    if (req.method === 'GET' && ref && VIDU_REFERENCE_IMAGES[ref[1]]) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=3600' });
      return res.end(await readFile(path.join(__dirname, VIDU_REFERENCE_IMAGES[ref[1]])));
    }
    // the objects on the table in that photo, with the picture card's front face
    const refScene = /^\/api\/vidu\/reference\/(\w+)\/scene$/.exec(pathname);
    if (req.method === 'GET' && refScene && VIDU_REFERENCE_SCENES[refScene[1]]) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' });
      return res.end(await readFile(path.join(__dirname, VIDU_REFERENCE_SCENES[refScene[1]])));
    }
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
    if (!isAllowedOrigin(req.headers.origin, req)) return sendJson(res, 403, { error: 'Forbidden origin' });
    const body = JSON.parse((await readBody(req, 24 * 1024 * 1024)) || '{}');
    if (pathname === '/api/vidu/scene') {
      const objects = await findSceneObjects(body.image);
      console.log('[vidu]', `found ${objects.length} objects on the table: ${objects.map((o) => o.name).join(', ')}`);
      return sendJson(res, 200, { objects });
    }
    if (pathname === '/api/vidu/session') {
      // the patient's image: one the page stored for this patient, else a reference photo kept in assets/
      let imageUri = typeof body.image === 'string' && VIDU_IMAGE_RE.test(body.image) ? body.image : null;
      const reference = VIDU_REFERENCE_IMAGES[body.reference];
      if (!imageUri && reference) imageUri = `data:image/jpeg;base64,${(await readFile(path.join(__dirname, reference))).toString('base64')}`;
      if (!imageUri) return sendJson(res, 400, { error: 'Choose an image for the Vidu character in the Developer tab.' });
      const p = body.pacing, num = (v, lo, hi) => Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : null;
      const pacing = p && Array.isArray(p.stretch) && num(p.stretch[0], 1, 4) && num(p.stretch[1], 1, 4)
        ? { stretch: [num(p.stretch[0], 1, 4), Math.max(num(p.stretch[0], 1, 4), num(p.stretch[1], 1, 4))], maxPauseS: num(p.maxPauseS, 0.5, 3.5) ?? 2.2 } : null;
      const host = (await freshEnv('VIDU_HOST')) || 'api.vidu.com';
      if (!/^api\.vidu\.(com|cn)$/.test(host)) return sendJson(res, 400, { error: 'VIDU_HOST must be api.vidu.com or api.vidu.cn' });
      const bridge = new ViduBridge({
        apiKey: await viduKey(),
        host,
        log: (m) => console.log('[vidu]', m),
        pacing,
        startDelayMs: num(body.startDelayMs, 0, 4000) ?? 1000,
        sendStudentText: body.sendStudentText === true,
        sendCodes: body.sendCodes !== false,
        onCut: saveCutReply,
        objects: Array.isArray(body.objects) ? body.objects.filter((o) => o?.name && (!o.crop || VIDU_IMAGE_RE.test(o.crop))).slice(0, 20) : [],
        // 'motion' (default): her own slow movement of the real object; 'reference': the old object picture
        objectMode: body.objectMode === 'reference' ? 'reference' : 'motion',
        hand: body.motor?.hand === 'right' ? 'right' : 'left',
        stagedMotion: body.stagedMotion === true,
        // her voice made slower, lower, softer and less crisp before Vidu (voice-fx.js); 0 = as Gemini sends it
        tiredVoice: num(body.tiredVoice, 0, 2) ?? 0,
        style: body.motionStyle === false ? null : motorStyle({ hand: body.motor?.hand === 'right' ? 'right' : 'left' }),
      });
      const info = await bridge.start({ imageUri, model: VIDU_MODELS.includes(body.model) ? body.model : 'vidu-s2', actions: body.actions === true });
      const id = crypto.randomUUID();
      avatarSessions.set(id, bridge);
      bridge.idleTimer = setTimeout(() => stopAvatarSession(id, 'USER_DISCONNECTED'), 120_000); // until a /live connection uses it
      return sendJson(res, 200, { id, ...info });
    }
    if (pathname === '/api/vidu/session/stop') {
      await stopAvatarSession(String(body.id ?? ''));
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    console.warn('[vidu]', err.message);
    return sendJson(res, err.status ?? 502, { error: err.message });
  }
}

async function stopAvatarSession(id, reason) {
  const bridge = avatarSessions.get(id);
  if (!bridge) return;
  avatarSessions.delete(id);
  clearTimeout(bridge.idleTimer);
  await bridge.stop(reason);
}

function handleLive(client, backend, { avatarSession = null } = {}) {
  let upstream = null;
  let setupSeen = false;
  const pending = [];
  const tag = `[live:${backend}]`;
  const rec = liveRecorder(tag);
  const avatar = avatarSession ? avatarSessions.get(avatarSession) : null;
  // per reply: seconds of audio vs characters of transcript (a steady "aaah" shows up as lots of audio for few words)
  let reply = { n: 1, bytes: 0, chars: 0 };
  const replyStats = (text) => {
    if (!text.includes('serverContent')) return;
    try {
      const sc = JSON.parse(text).serverContent;
      for (const part of sc?.modelTurn?.parts ?? []) if (part.inlineData?.data && /^audio\//.test(part.inlineData.mimeType ?? '')) reply.bytes += (part.inlineData.data.length * 3) / 4;
      if (sc?.outputTranscription?.text) reply.chars += sc.outputTranscription.text.length;
      if (sc?.turnComplete || sc?.interrupted) {
        if (reply.bytes || reply.chars) console.log(tag, `reply ${reply.n}${sc.interrupted ? ' (interrupted)' : ''}: ${(reply.bytes / 48000).toFixed(1)} s audio, ${reply.chars} chars of transcript`);
        reply = { n: reply.n + 1, bytes: 0, chars: 0 };
      }
    } catch {}
  };
  if (avatar) {
    clearTimeout(avatar.idleTimer);
    avatar.attach((event) => client.readyState === WebSocket.OPEN && client.send(JSON.stringify({ liveAvatarEvent: event })));
  }

  const closeClient = (code, reason) => {
    if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
      client.close(VALID_CLOSE(code) ? code : 1011, truncateReason(reason));
    }
  };

  client.on('message', async (data) => {
    const text = data.toString();
    if (setupSeen) {
      // commands for the avatar (not for Gemini)
      if (text.startsWith('{"liveAvatarCommand"')) {
        const { liveAvatarCommand: cmd } = JSON.parse(text);
        avatar?.note(`page asked ${cmd}`);
        if (cmd === 'interrupt') avatar?.interrupt();
        else if (cmd === 'listen') avatar?.listening(true);
        else if (cmd === 'stop_listening') avatar?.listening(false);
        // the naming task's picture card (Vidu): she leans in and looks at it, without touching it
        else if (cmd === 'look_at') avatar?.lookAt?.(String(JSON.parse(text).object ?? '').slice(0, 60));
        return;
      }
      rec?.fromClient(text);
      if (upstream?.readyState === WebSocket.OPEN) upstream.send(text);
      else pending.push(text);
      return;
    }

    setupSeen = true;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return closeClient(1007, 'First message must be a JSON setup message');
    }
    if (!msg.setup) return closeClient(1007, 'First message must be a setup message');

    const modelId = String(msg.setup.model || LIVE_MODEL).split('/').pop();
    if (!MODEL_ID_RE.test(modelId)) return closeClient(1008, 'Invalid model id');

    let target;
    try {
      target = await upstreamTarget(backend, modelId);
    } catch (err) {
      // a failed Google sign-in request says only "fetch failed": add why (DNS, reset, timeout)
      const why = err.cause?.code || err.cause?.message;
      const text = /fetch failed/i.test(err.message) ? `Google Cloud sign-in could not reach Google${why ? ` (${why})` : ''}. Check the internet connection and start again.` : err.message;
      console.warn(tag, 'setup failed:', err.message, why ?? '');
      return closeClient(1011, text.slice(0, 120)); // WebSocket close reasons are limited to 123 bytes
    }
    if (client.readyState !== WebSocket.OPEN) return;
    msg.setup.model = target.model;
    // a temperature outside 1–1.5 breaks Gemini's voice (steady tone, silence or garbled words), whatever the browser saved
    const g = msg.setup.generationConfig ?? {};
    if (g.temperature != null && voiceTemperature(g.temperature) !== g.temperature) {
      console.log(tag, `temperature ${g.temperature} changed to ${voiceTemperature(g.temperature)} (outside 1–1.5 breaks Gemini's voice)`);
      g.temperature = voiceTemperature(g.temperature);
    }
    rec?.setup(msg.setup);
    // content-free summary, to tell sessions apart when a reply goes wrong
    const prompt = msg.setup.systemInstruction?.parts?.map((p) => p.text ?? '').join('') ?? '';
    console.log(tag, `session: voice ${g.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName ?? '-'}, temperature ${g.temperature ?? 'default'}, vad ${JSON.stringify(msg.setup.realtimeInputConfig ?? {})}, prompt ${prompt.length} chars #${crypto.createHash('sha1').update(prompt).digest('hex').slice(0, 8)}${avatar ? ', HeyGen avatar' : ''}`);

    console.log(tag, `connecting model=${modelId} modality=${msg.setup.generationConfig?.responseModalities ?? '?'}`);
    upstream = new WebSocket(target.url, { headers: target.headers, maxPayload: 128 * 1024 * 1024 });

    upstream.on('open', () => {
      upstream.send(JSON.stringify(msg));
      for (const queued of pending.splice(0)) upstream.send(queued);
    });
    let upstreamSpoke = false;
    const guard = new DisclaimerGuard();
    const avatarErrors = new Set(); // each avatar error is logged once per session, not once per audio chunk
    upstream.on('message', (payload) => {
      upstreamSpoke = true;
      let text = payload.toString();
      rec?.fromModel(text);
      replyStats(text);
      let msg = null;
      if (text.includes('serverContent') || text.includes('toolCall')) {
        try {
          msg = JSON.parse(text);
        } catch {}
      }
      // Gemini's own medical disclaimer: the rest of that reply goes neither to the page nor to the avatar
      if (msg?.serverContent) {
        const wasCut = Boolean(guard.cut);
        const r = guard.filter(msg);
        if (r.found) {
          console.log(tag, `cut Gemini's medical disclaimer from a reply (kept: "${r.found.kept.slice(-80)}")`);
          avatar?.cutRest?.();
          if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ disclaimerCut: { kept: r.found.kept } }));
        }
        if (r.removed) console.log(tag, `removed: "${r.removed.slice(0, 200)}"`);
        if (!r.forward) return;
        if (r.found || wasCut) text = JSON.stringify(msg);
      }
      if (avatar && msg) {
        // a bug in the avatar's audio path must not stop the server (and every session and recording with it)
        try {
          avatar.onModelMessage(msg);
        } catch (err) {
          if (!avatarErrors.has(err.message)) console.error(tag, 'avatar could not take a model message:', err.stack ?? err.message);
          avatarErrors.add(err.message);
        }
      }
      if (client.readyState === WebSocket.OPEN) client.send(text);
    });
    upstream.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        let detail = body;
        try {
          detail = JSON.parse(body).error?.message ?? body;
        } catch {}
        console.warn(tag, `upstream HTTP ${res.statusCode}: ${detail}`);
        closeClient(1011, `Upstream HTTP ${res.statusCode}: ${detail}`);
      });
    });
    upstream.on('close', async (code, reason) => {
      let text = reason.toString();
      console.log(tag, `upstream closed code=${code} reason=${text || '-'}`);
      // A rejection before any reply on the API-key backend is usually a key or project problem.
      if (backend === 'gemini' && !upstreamSpoke && /Requests to this API|blocked|disabled|permission|denied|API key/i.test(text)) {
        text = (await keyProblemSummary().catch(() => null)) ?? text;
      }
      closeClient(code, text || `Upstream closed (${code})`);
    });
    upstream.on('error', (err) => {
      console.warn(tag, 'upstream error:', err.message);
      closeClient(1011, `Upstream error: ${err.message}`);
    });
  });

  client.on('close', () => {
    rec?.close();
    if (avatar) {
      avatar.attach(null);
      // a resume reconnects within seconds; otherwise the page went away without stopping it
      avatar.idleTimer = setTimeout(() => stopAvatarSession(avatarSession, 'USER_DISCONNECTED'), 60_000);
    }
    if (upstream && upstream.readyState <= WebSocket.OPEN) upstream.close();
  });
}

// ---------------------------------------------------------------------------

// session recordings of the student (recordings.js): kept in recordings/, gitignored
// RECORDINGS_DIR moves them, e.g. to a mounted bucket when hosted (a container's own disk is wiped on restart)
const RECORDINGS_DIR = path.resolve(env('RECORDINGS_DIR', path.join(__dirname, 'recordings')));
// RECORDINGS_CHUNKED=1 (hosted, a mounted bucket): each piece its own file (an older deploy's RECORDINGS_STAGING_DIR means the same)
const RECORDINGS_CHUNKED = env('RECORDINGS_CHUNKED') === '1' || Boolean(env('RECORDINGS_STAGING_DIR'));
const isAdmin = (req, searchParams) => {
  if (!ADMIN_KEY) return false;
  const given = Buffer.from(String(req.headers['x-admin-key'] ?? searchParams?.get('admin') ?? ''));
  const key = Buffer.from(ADMIN_KEY);
  return given.length === key.length && crypto.timingSafeEqual(given, key);
};
// a student's sign-in link (classroom.js): x-student-token, or ?s= where a header cannot be sent
const studentToken = (req, searchParams) => req.headers['x-student-token'] || searchParams?.get('s') || null;
// with an access key (a hosted copy every student's link opens), or a student's own link, each page lists only its own recordings
const recordings = recordingsApi(RECORDINGS_DIR, { log: (m) => console.log('[recording]', m), isAllowedOrigin, chunked: RECORDINGS_CHUNKED, privateList: (req, sp) => Boolean(ACCESS_KEY) || Boolean(studentToken(req, sp)), isAdmin });

// The class (classroom.js): roster, assignments, the students' graded sessions and their AI analysis. Instructor:
// the staff key on a hosted copy (ADMIN_KEY), or whoever uses this computer when there are no keys. CLASSROOM_DIR
// moves it (hosted: a mounted bucket, as the recordings: a container's own disk is wiped on restart).
const CLASSROOM_DIR = path.resolve(env('CLASSROOM_DIR', path.join(__dirname, 'classroom')));
const isInstructor = (req, searchParams) => (ADMIN_KEY ? isAdmin(req, searchParams) : !ACCESS_KEY);
const classroom = classroomApi(CLASSROOM_DIR, { isInstructor, analyze: analyzeSession, log: (m) => console.log('[class]', m), recordingsDir: RECORDINGS_DIR, isAllowedOrigin });

// Any error a request handler does not catch answers that request with a 500: unhandled, it would end the process
// and every student's session with it
const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    console.error(`[server] ${req.method} ${String(req.url).split('?')[0]}: ${err?.stack ?? err}`);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Internal error' }));
    else if (!res.writableEnded) res.end();
  });
});

async function route(req, res) {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  // the shared access key, or a student's own sign-in link
  if ((pathname.startsWith('/api/') || pathname.startsWith('/recordings/')) && !hasAccess(req, searchParams) && !(await classroom.studentFor(req, searchParams))) {
    return sendJson(res, 401, {
      error: studentToken(req, searchParams) ? 'This sign-in link is not valid any more. Ask your instructor for a new one.' : 'This copy of the lab needs its access key: open it with the full link (…?key=…).',
    });
  }
  if (await classroom.handle(req, res, pathname, searchParams)) return;
  if (await recordings.handle(req, res, pathname, searchParams)) return;
  if (req.method === 'GET' && (await recordings.serve(req, res, pathname, searchParams))) return;
  if (pathname.startsWith('/api/liveavatar/')) return handleLiveAvatarApi(req, res, pathname);
  if (pathname.startsWith('/api/vidu/')) return handleViduApi(req, res, pathname);
  if (pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, {
      backends: { gemini: Boolean(GEMINI_API_KEY), vertex: Boolean(GCP_PROJECT) },
      liveAvatar: Boolean(await freshEnv('LIVEAVATAR_API_KEY')),
      vidu: Boolean(await freshEnv('VIDU_API_KEY')),
      liveModel: LIVE_MODEL,
      feedbackModel: FEEDBACK_MODEL,
      vertexLocation: GCP_PROJECT ? GCP_LOCATION : null,
      embedOrigins: EMBED_ORIGINS,
      analysisVideo: ANALYSIS_VIDEO, // the student's page records a small video copy for the AI only with ANALYSIS_VIDEO=1
      // TEST_AVATAR=local|3d: the offline tests run sessions on a free built-in avatar instead of Vidu (the only one otherwise)
      testAvatar: ['local', '3d'].includes(env('TEST_AVATAR')) ? env('TEST_AVATAR') : null,
    });
  }
  if (pathname === '/api/check-key' && req.method === 'GET') {
    if (new URL(req.url, 'http://localhost').searchParams.get('backend') === 'vertex') {
      if (!GCP_PROJECT) return sendJson(res, 200, { ok: false, checks: [], error: 'GOOGLE_CLOUD_PROJECT is not set in .env' });
      return sendJson(res, 200, await checkVertexAuth());
    }
    if (!GEMINI_API_KEY) return sendJson(res, 200, { ok: false, checks: [], error: 'GEMINI_API_KEY is not set in .env' });
    return sendJson(res, 200, await checkGeminiKey());
  }
  if (pathname === '/api/diag' && req.method === 'POST') {
    if (!isAllowedOrigin(req.headers.origin, req)) return sendJson(res, 403, { error: 'Forbidden origin' });
    try {
      const d = JSON.parse(await readBody(req, 64 * 1024));
      console.log(`[diag] ${d.kind}: match ${d.match} | transcript "${d.transcript}" | avatar said "${d.avatarSaid}" | ${d.seconds} s | voice ${d.voice} | avatar ${String(d.avatar).slice(0, 8)} | heard "${d.heard ?? ''}"`);
    } catch {}
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/transcribe' && req.method === 'POST') {
    if (!isAllowedOrigin(req.headers.origin, req)) return sendJson(res, 403, { error: 'Forbidden origin' });
    return handleTranscribe(req, res);
  }
  if (pathname === '/api/feedback' && req.method === 'POST') {
    if (!isAllowedOrigin(req.headers.origin, req)) return sendJson(res, 403, { error: 'Forbidden origin' });
    return handleFeedback(req, res);
  }
  if (pathname === '/api/comfort/turn' && req.method === 'POST') {
    if (!isAllowedOrigin(req.headers.origin, req)) return sendJson(res, 403, { error: 'Forbidden origin' });
    return handleComfortTurn(req, res);
  }
  if (req.method === 'GET') return serveStatic(req, res);
  res.writeHead(405).end('Method not allowed');
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  const backend = url.searchParams.get('backend') === 'vertex' ? 'vertex' : 'gemini';
  const allowed = hasAccess(req, url.searchParams) || Boolean(await classroom.studentFor(req, url.searchParams).catch(() => null));
  if (url.pathname !== '/live' || !isAllowedOrigin(req.headers.origin, req) || !allowed) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => handleLive(ws, backend, { avatarSession: url.searchParams.get('liveavatar') }));
});

server.listen(PORT, HOST, () => {
  classroom.resume().catch((err) => console.error(`[class] could not resume: ${err.message}`));
  console.log(`VOICE Live Lab → http://localhost:${PORT}`);
  console.log(`  Gemini API key : ${GEMINI_API_KEY ? 'configured' : 'missing (set GEMINI_API_KEY in .env)'}`);
  const gcpAuth = GCP_API_KEY ? 'bound API key' : env('GOOGLE_CLOUD_ACCESS_TOKEN') ? 'access token' : 'Application Default Credentials';
  console.log(`  Google Cloud   : ${GCP_PROJECT ? `${GCP_PROJECT} @ ${GCP_LOCATION} via ${gcpAuth}` : 'not configured (needed for Live Avatar video)'}`);
  console.log(`  Live model     : ${LIVE_MODEL}   Feedback model: ${FEEDBACK_MODEL}`);
  console.log(`  Embedding      : ${EMBED_ORIGINS.join(' ') || 'none'} may embed this page${ACCESS_KEY ? ' · access key required' : ''}${HOST !== '127.0.0.1' ? ` · listening on ${HOST}` : ''}`);
});
