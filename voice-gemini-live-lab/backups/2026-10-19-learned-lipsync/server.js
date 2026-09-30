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
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILE = path.join(__dirname, '.env');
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
const HOST = '127.0.0.1';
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

function isAllowedOrigin(origin) {
  if (!origin) return true; // non-browser clients
  try {
    const { hostname, port } = new URL(origin);
    return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) && Number(port || 80) === PORT;
  } catch {
    return false;
  }
}

async function serveStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let rel = decodeURIComponent(url.pathname);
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
  let turn = { n: 1, audio: [], rate: 24000, text: '', heard: '', chunks: 0 };
  const finish = (how) => {
    if (!turn.audio.length && !turn.text) return;
    const secs = Buffer.concat(turn.audio).length / 2 / turn.rate;
    wav(`${id}-reply${turn.n}.wav`, turn.audio, turn.rate);
    console.log(tag, `reply ${turn.n} (${how}): ${secs.toFixed(1)} s audio in ${turn.chunks} chunks at ${turn.rate} Hz; heard "${turn.heard.trim()}"; said "${turn.text.trim()}"`);
    turn = { n: turn.n + 1, audio: [], rate: 24000, text: '', heard: '', chunks: 0 };
  };
  return {
    fromClient(text) {
      if (!text.includes('realtimeInput')) return;
      try {
        const a = JSON.parse(text).realtimeInput?.audio;
        if (a?.data) mic.push(Buffer.from(a.data, 'base64'));
      } catch {}
    },
    fromModel(text) {
      let m;
      try { m = JSON.parse(text); } catch { return; }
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
      if (mic.length) wav(`${id}-learner.wav`, mic, 16000);
    },
  };
}

function handleLive(client, backend) {
  let upstream = null;
  let setupSeen = false;
  const pending = [];
  const tag = `[live:${backend}]`;
  const rec = liveRecorder(tag);

  const closeClient = (code, reason) => {
    if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
      client.close(VALID_CLOSE(code) ? code : 1011, truncateReason(reason));
    }
  };

  client.on('message', async (data) => {
    const text = data.toString();
    if (setupSeen) {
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
      console.warn(tag, 'setup failed:', err.message);
      return closeClient(1011, err.message);
    }
    if (client.readyState !== WebSocket.OPEN) return;
    msg.setup.model = target.model;

    console.log(tag, `connecting model=${modelId} modality=${msg.setup.generationConfig?.responseModalities ?? '?'}`);
    upstream = new WebSocket(target.url, { headers: target.headers, maxPayload: 128 * 1024 * 1024 });

    upstream.on('open', () => {
      upstream.send(JSON.stringify(msg));
      for (const queued of pending.splice(0)) upstream.send(queued);
    });
    let upstreamSpoke = false;
    upstream.on('message', (payload) => {
      upstreamSpoke = true;
      const text = payload.toString();
      rec?.fromModel(text);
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
    if (upstream && upstream.readyState <= WebSocket.OPEN) upstream.close();
  });
}

// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, {
      backends: { gemini: Boolean(GEMINI_API_KEY), vertex: Boolean(GCP_PROJECT) },
      liveModel: LIVE_MODEL,
      feedbackModel: FEEDBACK_MODEL,
      vertexLocation: GCP_PROJECT ? GCP_LOCATION : null,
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
  if (pathname === '/api/feedback' && req.method === 'POST') {
    if (!isAllowedOrigin(req.headers.origin)) return sendJson(res, 403, { error: 'Forbidden origin' });
    return handleFeedback(req, res);
  }
  if (req.method === 'GET') return serveStatic(req, res);
  res.writeHead(405).end('Method not allowed');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  const backend = url.searchParams.get('backend') === 'vertex' ? 'vertex' : 'gemini';
  if (url.pathname !== '/live' || !isAllowedOrigin(req.headers.origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => handleLive(ws, backend));
});

server.listen(PORT, HOST, () => {
  console.log(`VOICE Live Lab → http://localhost:${PORT}`);
  console.log(`  Gemini API key : ${GEMINI_API_KEY ? 'configured' : 'missing (set GEMINI_API_KEY in .env)'}`);
  const gcpAuth = GCP_API_KEY ? 'bound API key' : env('GOOGLE_CLOUD_ACCESS_TOKEN') ? 'access token' : 'Application Default Credentials';
  console.log(`  Google Cloud   : ${GCP_PROJECT ? `${GCP_PROJECT} @ ${GCP_LOCATION} via ${gcpAuth}` : 'not configured (needed for Live Avatar video)'}`);
  console.log(`  Live model     : ${LIVE_MODEL}   Feedback model: ${FEEDBACK_MODEL}`);
});
