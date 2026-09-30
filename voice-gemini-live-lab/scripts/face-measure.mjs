// Measures faces in image sequences with MediaPipe Face Landmarker (in headless
// Chrome): the 52 ARKit blendshape scores plus mouth geometry from landmarks.
//
//   node scripts/face-measure.mjs <frames-root> <out-root> [--fps=25]
//
// <frames-root>/<group>/<clip>/000.jpg … → <out-root>/<group>/<clip>.json:
//   { fps, frames: [{ t, found, bs: {name: score}, mouth: { open, width, jaw, upper, lower } }] }
// Mouth geometry is in units of the inter-ocular distance: open = inner-lip gap,
// width = corner-to-corner, jaw = nose tip to chin, upper/lower = outer lip heights.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [framesRoot, outRoot, ...rest] = process.argv.slice(2);
const fps = Number(rest.find((a) => a.startsWith('--fps='))?.slice(6) ?? 25);
if (!framesRoot || !outRoot) {
  console.error('usage: node scripts/face-measure.mjs <frames-root> <out-root> [--fps=25]');
  process.exit(2);
}
const PORT = 8799;
// MediaPipe's face model (the same file the app's photo → 3D loads), cached locally
const MODEL_FILE = path.join(ROOT, '.cache/mediapipe/face_landmarker.task');
if (!existsSync(MODEL_FILE)) {
  mkdirSync(path.dirname(MODEL_FILE), { recursive: true });
  writeFileSync(MODEL_FILE, Buffer.from(await (await fetch('https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task')).arrayBuffer()));
}
const DEBUG_PORT = 9339;

const PAGE = `<!doctype html><meta charset="utf-8"><script type="module">
const mp = await import('/mp/vision_bundle.mjs');
const fileset = await mp.FilesetResolver.forVisionTasks('/mp/wasm');
// fetch the model once; every clip gets a fresh tracker from the same bytes
const modelBytes = new Uint8Array(await (await fetch('/model.task')).arrayBuffer());
const make = () => mp.FaceLandmarker.createFromOptions(fileset, {
  baseOptions: { modelAssetBuffer: modelBytes.slice(), delegate: 'CPU' },
  runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true,
});
const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
window.measure = async (urls, fps) => {
  const lm = await make(); // fresh tracker per clip (VIDEO mode keeps state between frames)
  const out = [];
  for (let i = 0; i < urls.length; i++) {
    const img = await createImageBitmap(await (await fetch(urls[i])).blob());
    const r = lm.detectForVideo(img, Math.round((i * 1000) / fps) + 1);
    const t = i / fps;
    if (!r.faceLandmarks?.length) { out.push({ t, found: false }); continue; }
    const L = r.faceLandmarks[0];
    const eyes = d(L[33], L[263]); // outer eye corners
    const bs = {};
    for (const c of r.faceBlendshapes[0].categories) if (c.categoryName !== '_neutral') bs[c.categoryName] = +c.score.toFixed(4);
    out.push({ t, found: true, bs, mouth: {
      open: +(d(L[13], L[14]) / eyes).toFixed(4),
      width: +(d(L[61], L[291]) / eyes).toFixed(4),
      jaw: +(d(L[1], L[152]) / eyes).toFixed(4),
      upper: +(d(L[0], L[13]) / eyes).toFixed(4),
      lower: +(d(L[14], L[17]) / eyes).toFixed(4),
    } });
  }
  lm.close();
  return out;
};
window.ready = true;
</script>`;

const MIME = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.jpg': 'image/jpeg', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE);
  if (url === '/model.task') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(readFileSync(MODEL_FILE));
  const file = url.startsWith('/mp/') ? path.join(ROOT, 'node_modules/@mediapipe/tasks-vision', url.slice(4)) : url.startsWith('/frames/') ? path.join(path.resolve(framesRoot), url.slice(8)) : null;
  if (!file || !existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const profile = mkdtempSync(path.join(tmpdir(), 'face-measure-'));
let chrome = null;
process.on('exit', () => {
  try { chrome?.kill('SIGKILL'); } catch {}
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
process.on('uncaughtException', (err) => {
  console.error(err);
  process.exit(1);
});
chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let version;
for (let i = 0; i < 100 && !version; i++) {
  try {
    version = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json();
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
});
const send = (method, params = {}, sessionId) => new Promise((r) => {
  const i = ++id;
  pending.set(i, r);
  ws.send(JSON.stringify({ id: i, method, params, sessionId }));
});
const { result: { targetId } } = await send('Target.createTarget', { url: `http://127.0.0.1:${PORT}/` });
const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result?.result?.value;
};
for (let i = 0; i < 200 && !(await evaluate('window.ready === true')); i++) await sleep(200);

let done = 0;
const t0 = Date.now();
for (const group of readdirSync(framesRoot).filter((g) => statSync(path.join(framesRoot, g)).isDirectory()).sort()) {
  for (const clip of readdirSync(path.join(framesRoot, group)).sort()) {
    const dir = path.join(framesRoot, group, clip);
    const outFile = path.join(outRoot, group, `${clip}.json`);
    if (!statSync(dir).isDirectory() || existsSync(outFile)) continue;
    const frames = readdirSync(dir).filter((f) => f.endsWith('.jpg') || f.endsWith('.png')).sort();
    const urls = frames.map((f) => `/frames/${group}/${clip}/${f}`);
    const result = await evaluate(`window.measure(${JSON.stringify(urls)}, ${fps})`);
    mkdirSync(path.dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify({ fps, frames: result }));
    done++;
    if (done % 20 === 0) console.log(`${done} clips, ${((Date.now() - t0) / done / 1000).toFixed(1)} s/clip`);
  }
}
console.log(`measured ${done} clips in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
ws.close();
chrome.kill();
server.close();
