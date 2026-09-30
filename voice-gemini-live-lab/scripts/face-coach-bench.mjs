// How the facial-movement prompt (public/js/face-coach.js) behaves on real video: runs MediaPipe Face
// Landmarker over each video frame by frame (headless Chrome), keeps the smile and brow scores, then applies
// the prompt rules. Prints, per video, how much of the time a face was found and when each rule would fire;
// writes the scores to test-output/face-bench/<name>.json and a picture of each firing moment.
//
//   node scripts/face-coach-bench.mjs <video.mp4>[@x,y,w,h crop] ... [--step=0.2]
import { spawn } from 'node:child_process';
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { FaceRule, FACE_RULES } from '../public/js/face-coach.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test-output', 'face-bench');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const STEP = Number(argv.find((a) => a.startsWith('--step='))?.split('=')[1] ?? 0.2);
const videos = argv.filter((a) => !a.startsWith('--')).map((a) => {
  const [file, crop] = a.split('@');
  return { file: path.resolve(file), crop: crop ? crop.split(',').map(Number) : null, name: path.basename(file).replace(/\.\w+$/, '') };
});
if (!videos.length) throw new Error('usage: node scripts/face-coach-bench.mjs video.mp4[@x,y,w,h] ...');
const PORT = 8815;
const DEBUG = 9495;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODEL = path.join(ROOT, '.cache/mediapipe/face_landmarker.task');

// a small static server: the page, the MediaPipe bundle and wasm, the model, the videos (with ranges for seeking)
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.mp4': 'video/mp4', '.task': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x').pathname;
  let file = null;
  if (u === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>face bench</title><body></body>');
  if (u.startsWith('/vendor/mediapipe/')) file = path.join(ROOT, 'node_modules/@mediapipe/tasks-vision', u.slice('/vendor/mediapipe/'.length));
  if (u === '/model.task') file = MODEL;
  const m = /^\/media\/(\d+)$/.exec(u);
  if (m) file = videos[Number(m[1])]?.file;
  if (!file || !existsSync(file)) return res.writeHead(404).end();
  const size = statSync(file).size;
  const type = TYPES[path.extname(file)] ?? (m ? 'video/mp4' : 'application/octet-stream');
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
  if (range) {
    const start = Number(range[1] || 0);
    const end = range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
  createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-face-'))}`, '--no-first-run', '--mute-audio', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
process.on('exit', () => {
  try { chrome.kill('SIGKILL'); } catch {}
  server.close();
});
let version;
for (let i = 0; i < 100 && !version; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${DEBUG}/json/version`)).json(); } catch { await sleep(150); }
}
const cdp = new WebSocket(version.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
await new Promise((r) => cdp.once('open', r));
let id = 0;
const pending = new Map();
cdp.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.id && pending.has(m.id)) (pending.get(m.id)(m), pending.delete(m.id));
});
const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pending.set(i, r); cdp.send(JSON.stringify({ id: i, method, params, sessionId })); });
const { result: { targetId } } = await send('Target.createTarget', { url: `http://127.0.0.1:${PORT}/` });
const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  return r.result.result.value;
};
await sleep(1000);
await ev(`(async () => {
  const { FilesetResolver, FaceLandmarker } = await import('/vendor/mediapipe/vision_bundle.mjs');
  const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
  window.lm = await FaceLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: '/model.task', delegate: 'CPU' }, runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true });
  window.ts = 0;
  return true;
})()`);

for (const [n, v] of videos.entries()) {
  const series = await ev(`(async () => {
    const v = document.createElement('video'); v.muted = true; v.src = '/media/${n}'; v.preload = 'auto';
    await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = () => j(new Error('cannot load video')); });
    const crop = ${JSON.stringify(v.crop)} ?? [0, 0, v.videoWidth, v.videoHeight];
    const c = document.createElement('canvas'); c.width = crop[2]; c.height = crop[3]; const g = c.getContext('2d');
    const out = [];
    for (let t = 0; t < v.duration - 0.05; t += ${STEP}) {
      v.currentTime = t;
      await new Promise((r) => { v.onseeked = r; setTimeout(r, 3000); });
      g.drawImage(v, crop[0], crop[1], crop[2], crop[3], 0, 0, crop[2], crop[3]);
      window.ts += 100;
      const res = window.lm.detectForVideo(c, window.ts);
      const cats = res.faceBlendshapes?.[0]?.categories;
      out.push(cats ? { t, s: Object.fromEntries(cats.filter((x) => /mouthSmile|browDown|browInnerUp|jawOpen/.test(x.categoryName)).map((x) => [x.categoryName, +x.score.toFixed(3)])) } : { t, s: null });
    }
    return { duration: v.duration, size: [v.videoWidth, v.videoHeight], out };
  })()`);
  writeFileSync(path.join(OUT, `${v.name}.json`), JSON.stringify(series));
  const withFace = series.out.filter((x) => x.s);
  console.log(`\n${v.name}: ${series.duration.toFixed(0)} s, ${series.size.join('x')}${v.crop ? ` crop ${v.crop.join(',')}` : ''}; face found in ${((withFace.length / series.out.length) * 100).toFixed(0)}% of ${series.out.length} frames`);
  for (const kind of Object.keys(FACE_RULES)) {
    const metric = FACE_RULES[kind].metric;
    const vals = withFace.map((x) => metric(x.s)).sort((a, b) => a - b);
    const q = (p) => (vals.length ? vals[Math.floor(p * (vals.length - 1))].toFixed(2) : '-');
    const rule = new FaceRule(kind, { cooldownSeconds: 0 });
    const fired = [];
    for (const x of series.out) {
      const p = rule.push(x.s, x.t);
      if (p) fired.push(`${x.t.toFixed(1)}s (${p.value.toFixed(2)} vs ${p.base.toFixed(2)})`);
    }
    console.log(`  ${kind.padEnd(6)} score median ${q(0.5)}, 90th ${q(0.9)}, max ${q(1)}; neutral ${rule.base?.toFixed(2) ?? '-'}; fires ${fired.length}×: ${fired.slice(0, 8).join(', ')}${fired.length > 8 ? ' …' : ''}`);
  }
}
process.exit(0);
