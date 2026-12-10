// Renders a recorded Vidu bench session through the hand-tremor layer offline (viewer.mjs, mode=offline) in headless
// Chrome, frame by frame, at a given tremor strength, so tremor.py can measure the drawn shake:
//   node scripts/vidu-bench/render-tremor.mjs <tag> [strength=1.5]
//   python3 scripts/vidu-bench/tremor.py <tag> <windows…> --video=<tag>-tremor<strength>
// The handle_object moments come from the session's own event log. The hand model is served from
// .cache/mediapipe instead of being fetched, so the run needs no network.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { OUT, ROOT } from './lib.mjs';

const [tag, strengthArg] = process.argv.slice(2);
if (!tag) throw new Error('usage: node scripts/vidu-bench/render-tremor.mjs <tag> [strength]');
const strength = Number(strengthArg ?? 1.5);
const run = JSON.parse(readFileSync(path.join(OUT, `${tag}.json`), 'utf8'));
const PORT = 8831;
const DEBUG = 9511;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODEL = path.join(ROOT, '.cache', 'mediapipe', 'hand_landmarker.task');
if (!existsSync(MODEL)) throw new Error(`missing ${MODEL}`);

// video time of each action: the recording ends when the session stopped (as tremor.py assumes)
const probe = spawn('python3', ['-c', `import cv2,sys; c=cv2.VideoCapture(sys.argv[1]); print(c.get(7)/c.get(5))`, path.join(OUT, run.video)]);
let out = '';
probe.stdout.on('data', (d) => (out += d));
await new Promise((r) => probe.on('close', r));
const duration = Number(out.trim());
const offset = run.events.find((e) => e.kind === 'stopped').t - duration;
const actions = run.events.filter((e) => e.kind === 'pick' || e.kind === 'put').map((e) => `${(e.t - offset).toFixed(2)}:${e.kind === 'pick' ? 'pick_up' : 'put_down'}`).join(',');
console.log(`${tag}: ${duration.toFixed(1)} s of video, actions ${actions}`);

const viewer = spawn(process.execPath, [path.join(ROOT, 'scripts', 'vidu-bench', 'viewer.mjs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => viewer.stdout.once('data', r));
const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-tremor-'))}`, '--no-first-run', '--mute-audio', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
const stop = () => { try { chrome.kill('SIGKILL'); } catch {} try { viewer.kill(); } catch {} };
process.on('exit', stop);
const { WebSocket } = await import('ws');
let version;
for (let i = 0; i < 100 && !version; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${DEBUG}/json/version`)).json(); } catch { await sleep(150); }
}
const cdp = new WebSocket(version.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
await new Promise((r) => cdp.once('open', r));
let id = 0;
const pending = new Map();
const handlers = [];
cdp.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.id && pending.has(m.id)) (pending.get(m.id)(m), pending.delete(m.id));
  else if (m.method) handlers.forEach((h) => h(m));
});
const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pending.set(i, r); cdp.send(JSON.stringify({ id: i, method, params, sessionId })); });
const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
// serve the hand model locally
const model = readFileSync(MODEL).toString('base64');
handlers.push((m) => {
  if (m.method === 'Fetch.requestPaused' && m.sessionId === sessionId) {
    send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/octet-stream' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: model }, sessionId);
  }
});
await send('Fetch.enable', { patterns: [{ urlPattern: '*hand_landmarker.task*' }] }, sessionId);
const fps = Number(run.fps ?? 24.72);
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?video=${encodeURIComponent(run.video)}&mode=offline&strength=${strength}&actions=${encodeURIComponent(actions)}` }, sessionId);
const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result?.result?.value;
const t0 = Date.now();
for (;;) {
  await sleep(2000);
  const [done, progress, log] = (await ev('[window.done ?? null, window.progress ?? 0, document.getElementById("log")?.textContent]')) ?? [];
  if (done) { console.log(`rendered ${done} in ${((Date.now() - t0) / 1000).toFixed(0)} s`); break; }
  if (/hand tremor off|error/i.test(log ?? '')) throw new Error(log);
  if (Date.now() - t0 > 20 * 60 * 1000) throw new Error(`timed out at ${(progress * 100).toFixed(0)}%`);
}
stop();
process.exit(0);
