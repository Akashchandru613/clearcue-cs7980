// Bench viewer: plays a recorded Vidu bench session through the page's hand-tremor layer (public/js/hand-tremor.js)
// and records what the canvas shows, so the tremor can be measured offline (tremor.py --video).
//   node scripts/vidu-bench/viewer.mjs [port]    then open /?video=<file in .cache/vidu-bench>
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { OUT, ROOT } from './lib.mjs';

const PORT = Number(process.argv[2] ?? process.env.PORT ?? 8799);
const TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json', '.jpg': 'image/jpeg' };
const MOUNTS = { '/bench/': OUT, '/vendor/mediapipe/': path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision'), '/js/': path.join(ROOT, 'public', 'js') };

const PAGE = `<!doctype html><meta charset="utf-8"><title>Bench viewer</title>
<style>body{margin:0;background:#111;color:#ddd;font:13px system-ui} .wrap{position:relative;width:1290px;height:720px} video,canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:cover} #log{padding:6px}</style>
<div class="wrap"><video id="v" muted playsinline crossorigin="anonymous"></video><canvas id="c" hidden></canvas></div><div id="log">loading…</div>
<script type="module">
import { HandTremor } from '/js/hand-tremor.js';
const q = new URLSearchParams(location.search);
const v = document.getElementById('v'), c = document.getElementById('c'), log = (m) => (document.getElementById('log').textContent = m);
v.src = '/bench/' + q.get('video');
await new Promise((r) => (v.onloadeddata = r));
const t = new HandTremor({ video: v, canvas: c, side: 'right', strength: Number(q.get('strength') ?? 1), log });
window.tremor = t;
if (q.get('mode') === 'offline') {
  // every frame in turn: seek, find the hand, draw, save; independent of the page's timers and frame callbacks
  await t.start({ auto: false });
  const fps = Number(q.get('fps') ?? 24.72), n = Math.floor(v.duration * fps);
  const run = q.get('video').replace(/\\.mp4$/, '') + '-tremor' + (q.get('strength') ?? '1');
  // the session's handle_object moments, in video seconds ("6.7:pick_up,16.8:put_down,…"), as the page would get them
  const actions = (q.get('actions') ?? '').split(',').filter(Boolean).map((s) => s.split(':')).map(([at, kind]) => ({ at: Number(at), kind }));
  window.progress = 0;
  (async () => {
    for (let i = 0; i < n; i++) {
      v.currentTime = (i + 0.5) / fps;
      await new Promise((r) => (v.onseeked = r));
      for (const a of actions) if (!a.done && a.at <= i / fps) { a.done = true; t.action(a.kind, (i * 1000) / fps); }
      t.step((i * 1000) / fps, i / fps);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
      await fetch('/frame?run=' + encodeURIComponent(run) + '&i=' + i, { method: 'POST', body: blob });
      window.progress = (i + 1) / n;
      if (i % 50 === 0) log('offline ' + (i + 1) + '/' + n);
    }
    window.done = run;
    log('offline done: ' + n + ' frames');
  })();
  throw new Error('offline mode running'); // stop the live path below
}
await t.start();
const rec = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 12e6 });
const chunks = [];
rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
rec.onstop = async () => {
  const blob = new Blob(chunks, { type: 'video/webm' });
  const name = q.get('video').replace(/\\.mp4$/, '') + '-tremor' + (q.get('strength') ?? '1') + '.webm';
  await fetch('/save?name=' + encodeURIComponent(name), { method: 'POST', body: blob });
  log('saved ' + name + ' (' + (blob.size / 1e6).toFixed(1) + ' MB)');
  window.done = name;
};
v.onended = () => rec.stop();
await v.play();
rec.start(1000);
log('playing + recording');
</script>`;

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'POST' && url.pathname === '/save') {
      const name = path.basename(url.searchParams.get('name') ?? 'out.webm');
      const chunks = [];
      for await (const c of req) chunks.push(c);
      await writeFile(path.join(OUT, name), Buffer.concat(chunks));
      res.writeHead(200).end('ok');
      return;
    }
    if (req.method === 'POST' && url.pathname === '/frame') {
      const dir = path.join(OUT, path.basename(url.searchParams.get('run') ?? 'frames'));
      const i = Number(url.searchParams.get('i'));
      const chunks = [];
      for await (const c of req) chunks.push(c);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, `f_${String(i).padStart(5, '0')}.jpg`), Buffer.concat(chunks));
      res.writeHead(200).end('ok');
      return;
    }
    if (url.pathname === '/') return res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(PAGE);
    const mount = Object.keys(MOUNTS).find((m) => url.pathname.startsWith(m));
    if (!mount) return res.writeHead(404).end();
    const file = path.join(MOUNTS[mount], path.normalize(decodeURIComponent(url.pathname.slice(mount.length))).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(MOUNTS[mount])) return res.writeHead(403).end();
    const st = await stat(file);
    const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    if (range) {
      const start = Number(range[1]), end = range[2] ? Number(range[2]) : st.size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
      return createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404).end();
  }
}).listen(PORT, '127.0.0.1', () => console.log(`bench viewer on http://127.0.0.1:${PORT}/`));
