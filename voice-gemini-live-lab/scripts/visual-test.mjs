// Visual test harness: renders the 3D avatar test page in headless Chrome
// and saves screenshots for a list of scripted steps.
//
//   node scripts/visual-test.mjs <plan.json> <outDir>
//
// plan.json: { "url": "/avatar-test.html?character=maria", "width": 900, "height": 900,
//              "steps": [ { "name": "neutral", "eval": "avatarTest.setEmotion(0)", "wait": 800 }, ... ] }
// Each step evaluates JS in the page (awaited), waits, then captures <outDir>/<name>.png.
// Console errors and page exceptions are printed and make the run exit non-zero.

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.TEST_PORT || 8797);
const DEBUG_PORT = Number(process.env.DEBUG_PORT || 9337);

const [planPath, outDir] = process.argv.slice(2);
if (!planPath || !outDir) {
  console.error('usage: node scripts/visual-test.mjs <plan.json> <outDir>');
  process.exit(2);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(150);
  }
}

// 1. App server on a private port
const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
await waitFor(async () => (await fetch(`http://127.0.0.1:${PORT}/api/config`)).ok, 10000, 'app server');

// 2. Headless Chrome with software WebGL
const profile = mkdtempSync(path.join(tmpdir(), 'vll-chrome-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${DEBUG_PORT}`,
  `--user-data-dir=${profile}`,
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio',
  // Auto-accept media permission; Chrome's fake microphone plays a periodic tone.
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--no-first-run',
  '--no-default-browser-check',
  `--window-size=${plan.width || 900},${plan.height || 900}`,
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

let exitCode = 0;
try {
  const version = await waitFor(async () => (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json(), 15000, 'chrome');
  const ws = new WebSocket(version.webSocketDebuggerUrl, { maxPayload: 512 * 1024 * 1024 });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  let nextId = 1;
  const pending = new Map();
  let sessionId = null;
  const problems = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`)) : resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      const type = msg.params.type;
      // MediaPipe's WASM logs routine info ("INFO: Created TensorFlow Lite XNNPACK delegate") via console.error.
      const benign = /^INFO:|^[IW]\d{4} /.test(text);
      if (!benign || process.env.VERBOSE) console.log(`  [page ${type}] ${text}`);
      if (type === 'error' && !benign) problems.push(text);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      const text = `${d.text} ${d.exception?.description ?? ''}`;
      console.log(`  [page exception] ${text}`);
      problems.push(text);
    }
  });
  const send = (method, params = {}, sid = sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
    });

  // Grant mic/camera up front so getUserMedia resolves (with the fake devices) instead of waiting on a prompt.
  await send('Browser.grantPermissions', { origin: `http://127.0.0.1:${PORT}`, permissions: ['audioCapture', 'videoCapture'] }, null);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, null);
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }, null));
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: plan.width || 900, height: plan.height || 900, deviceScaleFactor: 1, mobile: false });

  const evaluate = async (expression, timeout = 120000) => {
    const res = await send('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true, timeout });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    return res.result.value;
  };

  console.log(`loading ${plan.url}`);
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}${plan.url}` });
  // plan.ready: JS expression that becomes truthy when the page is ready (default: the 3D test bench)
  const ready = plan.ready || 'window.avatarTest?.ready === true || window.avatarTest?.error';
  await waitFor(() => evaluate(`return ${ready}`), plan.loadTimeout || 120000, plan.ready || 'avatarTest.ready');
  const loadError = await evaluate('return window.avatarTest?.error || null');
  if (loadError) throw new Error(`page reported: ${loadError}`);
  const info = await evaluate('return window.avatarTest?.info ? window.avatarTest.info() : null');
  if (info) writeFileSync(path.join(outDir, 'info.json'), JSON.stringify(info, null, 2));

  for (const step of plan.steps) {
    const value = step.eval ? await evaluate(step.eval) : undefined;
    if (value !== undefined) console.log(`  ${step.name}: ${JSON.stringify(value).slice(0, Number(process.env.MAX_LOG || 1200))}`);
    // plan.expect: { stepName: { key: expectedValue } } — compared with the step's returned object
    for (const [key, expected] of Object.entries(plan.expect?.[step.name] ?? {})) {
      const actual = value?.[key];
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        const msg = `expectation failed at ${step.name}: ${key} = ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`;
        console.log(`  ✗ ${msg}`);
        problems.push(msg);
      } else console.log(`  ✓ ${step.name}: ${key} = ${JSON.stringify(expected)}`);
    }
    await sleep(step.wait ?? 400);
    if (step.shot === false) continue;
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(outDir, `${step.name}.png`), Buffer.from(shot.data, 'base64'));
    console.log(`  saved ${step.name}.png`);
  }
  if (problems.length) {
    console.log(`\n${problems.length} console error(s)/exception(s) — see above`);
    exitCode = 1;
  }
  ws.close();
} catch (err) {
  console.error('visual test failed:', err.message);
  exitCode = 1;
} finally {
  chrome.kill('SIGKILL');
  server.kill('SIGKILL');
}
process.exit(exitCode);
