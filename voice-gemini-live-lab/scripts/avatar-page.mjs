// Opens the 3D avatar test bench (public/avatar-test.html) in headless Chrome
// against a private copy of the app server, for the lip-sync measurement tools.
//   const page = await openAvatarPage({ character: 'maria' });
//   await page.evaluate('window.avatarTest.info()');  …  page.close();
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openAvatarPage({ character = 'maria', port = Number(process.env.TEST_PORT || 8796), debugPort = 9338 } = {}) {
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  let chrome = null;
  // never leave a headless Chrome or server running, even after an error
  const cleanup = () => {
    try { chrome?.kill('SIGKILL'); } catch {}
    try { server.kill('SIGKILL'); } catch {}
  };
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
  process.on('uncaughtException', (err) => {
    console.error(err);
    process.exit(1);
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/config`)).ok) break;
    } catch {}
    await sleep(100);
  }
  const profile = mkdtempSync(path.join(tmpdir(), 'avatar-measure-'));
  chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-first-run', '--mute-audio', '--window-size=520,600', 'about:blank'], { stdio: 'ignore' });
  let version;
  for (let i = 0; i < 100 && !version; i++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
    } catch {
      await sleep(150);
    }
  }
  const ws = new WebSocket(version.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
  await new Promise((r) => ws.once('open', r));
  let id = 0;
  const pending = new Map();
  ws.on('message', (m) => {
    const msg = JSON.parse(m);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
    if (msg.method === 'Runtime.exceptionThrown') console.log('page exception', JSON.stringify(msg.params.exceptionDetails).slice(0, 300));
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params, sessionId }));
    });
  const { result: { targetId } } = await send('Target.createTarget', { url: `http://127.0.0.1:${port}/avatar-test.html?character=${character}&still&framing=closeup` });
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
    return r.result?.result?.value;
  };
  for (let i = 0; i < 600 && !(await evaluate('window.avatarTest?.ready === true')); i++) await sleep(200);
  // MediaPipe's face model, from the local cache (scripts/face-measure.mjs downloads it)
  const modelFile = path.join(ROOT, '.cache/mediapipe/face_landmarker.task');
  if (existsSync(modelFile)) await evaluate(`window.__faceModelB64 = ${JSON.stringify(readFileSync(modelFile).toString('base64'))}; true`);
  return {
    evaluate,
    close() {
      ws.close();
      cleanup();
    },
  };
}
