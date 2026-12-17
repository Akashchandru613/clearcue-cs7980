// Embedding, end to end and offline: a "VOICE" page on another origin frames the lab (?embed=1), starts and ends
// a session by message, and receives the lab's events and the saved recording's link. Uses the mock Live server
// (no paid service), Chrome's fake camera and microphone, an access key, and a throwaway recordings folder.
// Also checks: another origin cannot frame the lab, and the API, live relay and recordings refuse a missing key.
//
//   node tests/e2e/embed-e2e.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-output', 'embed-e2e');
mkdirSync(OUT, { recursive: true });
const LAB = 8820;
const MOCK = 8821;
const VOICE = 8822; // the allowed embedding origin
const OTHER = 8823; // not allowed
const DEBUG = 9497;
const KEY = 'test-key-7f3a';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)} s]`, ...m);
const recDir = mkdtempSync(path.join(tmpdir(), 'vll-embed-rec-'));
const labUrl = `http://localhost:${LAB}/?embed=1&patient=maria&avatar=2d&task=naming&key=${KEY}`;

// the host pages: frame the lab, log its messages, send it commands
const host = (port) =>
  http
    .createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><title>VOICE test host</title>
<body style="margin:0;font:14px system-ui;background:#eef2f5">
<div style="padding:8px 12px;background:#163a52;color:#fff">VOICE test host (${port}) embedding the lab</div>
<iframe id="lab" src="${labUrl}" allow="camera; microphone; autoplay" style="width:100%;height:820px;border:0"></iframe>
<script>
  window.__messages = [];
  window.addEventListener('message', (e) => { if (e.origin === 'http://localhost:${LAB}' && e.data?.source === 'vovipa') window.__messages.push(e.data); });
  window.__send = (m) => document.getElementById('lab').contentWindow.postMessage({ target: 'vovipa', ...m }, 'http://localhost:${LAB}');
</script>`);
    })
    .listen(port, '127.0.0.1');
const voice = host(VOICE);
const other = host(OTHER);

const mock = spawn(process.execPath, ['tests/mock-live-server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(MOCK) }, stdio: 'ignore' });
const server = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(LAB), GEMINI_API_KEY: 'mock', ENV_FILE: 'tests/no-such.env', TEST_AVATAR: 'local', GEMINI_LIVE_WS_URL: `ws://127.0.0.1:${MOCK}/`, ACCESS_KEY: KEY, EMBED_ORIGINS: `http://127.0.0.1:${VOICE}`, RECORDINGS_DIR: recDir },
  stdio: 'ignore',
});
const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-embed-'))}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });
const cleanup = () => {
  for (const p of [chrome, server, mock]) try { p.kill('SIGKILL'); } catch {}
  voice.close();
  other.close();
  rmSync(recDir, { recursive: true, force: true });
};
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`http://127.0.0.1:${LAB}/api/config`, { headers: { 'x-access-key': KEY } })).ok) break; } catch {}
  await sleep(150);
}

// ---- the key is required ----------------------------------------------------------------------------------------------
const noKey = await fetch(`http://127.0.0.1:${LAB}/api/config`);
const withKey = await fetch(`http://127.0.0.1:${LAB}/api/config`, { headers: { 'x-access-key': KEY } });
const page = await fetch(`http://127.0.0.1:${LAB}/`);
const liveNoKey = await new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${LAB}/live?backend=gemini`);
  ws.on('open', () => (ws.close(), resolve('opened')));
  ws.on('unexpected-response', (_, res) => resolve(`refused (${res.statusCode})`));
  ws.on('error', () => resolve('refused'));
});
log('API without key:', noKey.status, '· with key:', withKey.status, '· live relay without key:', liveNoKey);
log('page headers: CSP =', page.headers.get('content-security-policy'));

// ---- the browser ------------------------------------------------------------------------------------------------------
let version;
for (let i = 0; i < 100 && !version; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${DEBUG}/json/version`)).json(); } catch { await sleep(150); }
}
const cdp = new WebSocket(version.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
await new Promise((r) => cdp.once('open', r));
let id = 0;
const pending = new Map();
const logs = [];
cdp.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.id && pending.has(m.id)) (pending.get(m.id)(m), pending.delete(m.id));
  if (m.method === 'Log.entryAdded') logs.push(m.params.entry.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') logs.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
});
const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pending.set(i, r); cdp.send(JSON.stringify({ id: i, method, params, sessionId })); });
async function open(url) {
  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Page.navigate', { url }, sessionId);
  const ev = async (expression, gesture = false) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: gesture }, sessionId);
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  return { sessionId, ev, shot: async (name) => writeFileSync(path.join(OUT, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' }, sessionId)).result.data, 'base64')) };
}
const types = (p) => p.ev(`(window.__messages ?? []).map((m) => m.type)`);
const waitFor = async (p, type, ms = 30000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if ((await types(p)).includes(type)) return true;
    await sleep(250);
  }
  return false;
};

const v = await open(`http://127.0.0.1:${VOICE}/`);
const ready = await waitFor(v, 'ready');
log('VOICE host got "ready":', ready, JSON.stringify((await v.ev(`window.__messages.find((m) => m.type === 'ready')`)) ?? {}));
await v.ev(`window.__send({ type: 'start' })`, true);
const started = await waitFor(v, 'session_started');
log('session started by message:', started);
await sleep(5000);
await v.shot('01-embedded-session.png');
await v.ev(`window.__send({ type: 'end' })`, true);
const ended = await waitFor(v, 'session_ended');
const saved = await waitFor(v, 'recording_saved', 20000);
const msgs = await v.ev(`window.__messages.map(({ evidence, ...m }) => ({ ...m, evidence: evidence ? { turns: evidence.turns?.length, events: evidence.events?.length } : undefined }))`);
log('messages:', JSON.stringify(msgs.map((m) => m.type)));
const rec = msgs.find((m) => m.type === 'recording_saved');
log('recording_saved:', JSON.stringify(rec));
let recFetch = null;
let recNoKey = null;
if (rec?.urls?.[0]) {
  const u = rec.urls[0];
  const r = await fetch(u);
  recFetch = `${r.status} ${r.headers.get('content-type')} ${(await r.arrayBuffer()).byteLength} bytes`;
  recNoKey = (await fetch(u.replace(/[?&]key=[^&]+/, ''))).status;
}
log('recording link with key:', recFetch, '· without key:', recNoKey, '· files in the recordings folder:', readdirSync(recDir).length);

// ---- an origin that is not allowed cannot frame it --------------------------------------------------------------------
logs.length = 0;
const o = await open(`http://127.0.0.1:${OTHER}/`);
await sleep(3000);
const otherReady = await o.ev(`(window.__messages ?? []).length`);
const refused = logs.some((l) => /frame-ancestors|Refused to frame/i.test(l));
log('other origin: messages received', otherReady, '· browser refused to frame it:', refused);
await o.shot('02-other-origin-refused.png');

const ok = {
  keyRequired: noKey.status === 401 && withKey.status === 200 && /refused/.test(liveNoKey),
  framingLimited: /frame-ancestors 'self' http:\/\/127\.0\.0\.1:8822/.test(page.headers.get('content-security-policy') ?? ''),
  readyMessage: ready,
  startedByMessage: started,
  endedByMessage: ended,
  recordingSavedAndReachable: saved && /^200 video\//.test(recFetch ?? '') && recNoKey === 401,
  otherOriginRefused: refused && otherReady === 0,
};
log('RESULT', ok);
process.exit(Object.values(ok).every(Boolean) ? 0 : 1);
