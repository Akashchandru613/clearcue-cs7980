// Movement capture bench: does the app's detection (public/js/movement-vision.js + movement.js) see the right
// movements, and nothing else?
//
//   node scripts/movement-bench.mjs synthetic [--variant=name,…] [--snaps]
//   node scripts/movement-bench.mjs replay | sweep   (saved runs through the current tracker; sweep changes one setting
//                                                    at a time to see how far it can move before checks fail)
//     A 3D person (Maria or Ben, public/js/avatar3d.js) performs a scripted 80 s scenario in front of a
//     webcam-like camera (scripts/movement-bench/scenario.js): nods, talking, looking down and aside, a glance, a
//     head shake, leaning in and back, a hand gesture, pointing, a hand on the chin. Every frame is rendered and
//     read by the same code the app runs, and each step is checked against what it must report.
//
// Needs the MediaPipe models in .cache/mediapipe (face_landmarker.task, hand_landmarker.task) and the Rocketbox
// models (npm run fetch-models). Report: test-output/movement-bench/report.json and report.md.
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test-output', 'movement-bench');
const args = Object.fromEntries(process.argv.slice(3).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const mode = process.argv[2] ?? 'synthetic';
const PORT = 8824;
const DEBUG = 9502;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the conditions: who, picture size, camera, speed and size of the movements, sensor noise
export const VARIANTS = {
  base: { character: 'maria', width: 640, height: 480, fps: 15 },
  ben: { character: 'ben', width: 640, height: 480, fps: 15 },
  hd: { character: 'maria', width: 1280, height: 720, fps: 15 },
  fps10: { character: 'maria', width: 640, height: 480, fps: 10 },
  noisy: { character: 'ben', width: 640, height: 480, fps: 15, noise: 0.8 },
  above: { character: 'maria', width: 640, height: 480, fps: 15, above: 0.06 },
  fast: { character: 'ben', width: 640, height: 480, fps: 15, speed: 1.5 },
  // smaller movements, down to the smallest nod counted (5° of measured head movement, about 4.3° true)
  small: { character: 'maria', width: 640, height: 480, fps: 15, size: 0.85 },
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.task': 'application/octet-stream' };

function serve() {
  const map = [
    ['/bench/', path.join(ROOT, 'scripts', 'movement-bench')],
    ['/vendor/three/', path.join(ROOT, 'node_modules', 'three')],
    ['/vendor/mediapipe/', path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision')],
    ['/mp/', path.join(ROOT, '.cache', 'mediapipe')],
    ['/takes/', path.join(ROOT, '.cache', 'movement-takes.nosync')],
    ['/', path.join(ROOT, 'public')],
  ];
  const server = http.createServer((req, res) => {
    let u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (u === '/') u = '/bench/page.html';
    const [prefix, dir] = map.find(([p]) => u.startsWith(p));
    const file = path.normalize(path.join(dir, u.slice(prefix.length)));
    if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory()) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Content-Length': statSync(file).size });
    createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(PORT, '127.0.0.1', () => r(server)));
}

async function browser() {
  const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-move-'))}`, '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-first-run', '--mute-audio', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
  process.on('exit', () => {
    try {
      chrome.kill('SIGKILL');
    } catch {}
  });
  const { WebSocket } = await import('ws');
  let version;
  for (let i = 0; i < 100 && !version; i++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${DEBUG}/json/version`)).json();
    } catch {
      await sleep(150);
    }
  }
  const cdp = new WebSocket(version.webSocketDebuggerUrl, { maxPayload: 512 * 1024 * 1024 });
  await new Promise((r) => cdp.once('open', r));
  let id = 0;
  const pending = new Map();
  const logs = [];
  cdp.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) (pending.get(m.id)(m), pending.delete(m.id));
    if (m.method === 'Runtime.exceptionThrown') logs.push(`exception: ${m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text}`);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') logs.push(`console: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  });
  const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pending.set(i, r); cdp.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const page = async (url) => {
    const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
    const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Runtime.enable', {}, sessionId);
    await send('Page.navigate', { url }, sessionId);
    const ev = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
      return r.result.result.value;
    };
    for (let i = 0; i < 100; i++) {
      if (await ev('typeof window.bench === "object"').catch(() => false)) break;
      await sleep(100);
    }
    return { ev, close: () => send('Target.closeTarget', { targetId }) };
  };
  return { page, logs, close: () => chrome.kill('SIGKILL') };
}

/** Check a run against its scenario: every step's expectation, and quiet everywhere else. */
export function score(run, { human = false } = {}) {
  const checks = [];
  // a person starts a moment after the instruction appears and may finish late: wider windows for takes
  // a person reads the instruction (2-3 s on a real take), moves (1-1.5 s), and the state needs 0.8 s held to show
  const W = human ? { after: 4, quiet: 4, holdFrom: 2.2, holdTo: 0.3, back: 4, lag: 5 } : { after: 2.2, quiet: 2.2, holdFrom: 1.4, holdTo: 0.7, back: 1.5 };
  // pointing at the screen points at the camera too, which hides the finger's shape: a person's point may come out
  // as a gesture (both suggest the Gestural cue)
  const accepts = (want, kind) => kind === want || (human && want === 'point' && kind === 'gesture');
  const events = run.summary.events;
  const at = (t) => run.frames.find((f) => f.t >= t);
  const steps = run.steps;
  const ok = (name, pass, info = '') => checks.push({ name, pass: Boolean(pass), info });
  for (const [i, s] of steps.entries()) {
    const e = s.expect ?? {};
    // an event comes about a second after its movement ends (a nod counts once the head has stayed still): quiet
    // steps start being judged 2.2 s after a step that expects one
    const quietFrom = s.from + (steps[i - 1]?.expect?.event ? W.quiet : human && (steps[i - 1]?.expect?.posture || steps[i - 1]?.expect?.lean) ? W.back : 0);
    const win = events.filter((x) => x.t >= s.from && x.t <= s.to + W.after);
    if (e.event) {
      const mine = win.filter((x) => accepts(e.event, x.kind));
      const other = win.filter((x) => !accepts(e.event, x.kind));
      ok(`${s.kind} @${s.from.toFixed(1)}s: one ${e.event}`, mine.length === 1 && !other.length, `${win.map((x) => `${x.kind}@${x.t}`).join(' ') || 'nothing'}`);
    }
    if (e.none === true) {
      const loud = events.filter((x) => x.t >= quietFrom && x.t <= s.to + 0.5);
      ok(`${s.kind} @${s.from.toFixed(1)}s: no movement reported`, !loud.length, loud.map((x) => `${x.kind}@${x.t}`).join(' '));
    }
    if (typeof e.none === 'string') ok(`${s.kind} @${s.from.toFixed(1)}s: no ${e.none}`, !win.some((x) => x.kind === e.none), win.map((x) => `${x.kind}@${x.t}`).join(' '));
    for (const track of ['posture', 'lean']) {
      if (!e[track]) continue;
      if (human) {
        // a person reads the instruction first: from when the state first shows (at most `lag` s late), it must
        // hold until the step is over
        const first = run.frames.find((f) => f.t >= s.from && f.t <= s.from + W.lag && f[track] === e[track]);
        if (!first) {
          ok(`${s.kind} @${s.from.toFixed(1)}s: ${track} ${e[track]}`, false, `not seen within ${W.lag} s`);
          continue;
        }
        // until just after the step ends (a person who started late still stops when the next instruction shows)
        const fs = run.frames.filter((f) => f.t >= first.t && f.t <= Math.max(first.t + 1, s.to + 0.8));
        const share = fs.filter((f) => f[track] === e[track]).length / Math.max(1, fs.length);
        ok(`${s.kind} @${s.from.toFixed(1)}s: ${track} ${e[track]}`, share >= 0.9, `${Math.round(share * 100)}% of ${fs.length} frames from ${first.t.toFixed(1)} s`);
        continue;
      }
      const fs = run.frames.filter((f) => f.t >= s.from + W.holdFrom && f.t <= s.to - W.holdTo);
      const share = fs.filter((f) => f[track] === e[track]).length / Math.max(1, fs.length);
      ok(`${s.kind} @${s.from.toFixed(1)}s: ${track} ${e[track]}`, share >= 0.95, `${Math.round(share * 100)}% of ${fs.length} frames`);
    }
  }
  // outside the posture and lean steps (with a margin for coming back), facing and in the usual position
  const busy = steps.filter((s) => s.expect?.posture || s.expect?.lean || (human && s.expect?.event)).map((s) => [s.from - 0.2, s.to + W.back]);
  const calm = run.frames.filter((f) => f.t >= 4 && f.posture && !busy.some(([a, b]) => f.t >= a && f.t <= b));
  const wrong = calm.filter((f) => f.posture !== 'facing' || f.lean !== 'usual');
  ok('elsewhere: facing, usual distance', wrong.length / Math.max(1, calm.length) <= 0.01, `${wrong.length} of ${calm.length} frames off${wrong.length ? `: ${[...new Set(wrong.slice(0, 6).map((f) => `${f.t.toFixed(1)}s ${f.posture}/${f.lean}`))].join(', ')}` : ''}`);
  const faces = run.frames.filter((f) => f.face).length / run.frames.length;
  ok('face found in every frame', faces >= 0.99, `${Math.round(faces * 1000) / 10}%`);
  // how often the hand is found (a measure of MediaPipe on these pictures, not of the tracker; synthetic only, as a
  // person's hand is out of view while they read the instruction and blurs when it moves)
  const handSteps = human ? [] : steps.filter((s) => ['gesture', 'point', 'touch'].includes(s.kind));
  for (const s of handSteps) {
    const fs = run.frames.filter((f) => f.t >= s.from + 0.8 && f.t <= s.to - 0.8);
    const seen = fs.filter((f) => f.hands.length).length / Math.max(1, fs.length);
    ok(`${s.kind} @${s.from.toFixed(1)}s: hand found`, seen >= 0.9, `${Math.round(seen * 100)}%`);
  }
  return { passed: checks.filter((c) => c.pass).length, total: checks.length, checks };
}

async function synthetic() {
  if (!existsSync(path.join(ROOT, '.cache/mediapipe/hand_landmarker.task'))) throw new Error('missing .cache/mediapipe/hand_landmarker.task');
  mkdirSync(OUT, { recursive: true });
  const server = await serve();
  const b = await browser();
  const names = args.variant ? String(args.variant).split(',') : Object.keys(VARIANTS);
  const report = {};
  try {
    for (const name of names) {
      const v = VARIANTS[name];
      if (!v) throw new Error(`no variant ${name}`);
      const t0 = Date.now();
      const p = await b.page(`http://127.0.0.1:${PORT}/`);
      const info = await p.ev(`bench.load(${JSON.stringify({ character: v.character, width: v.width, height: v.height, above: v.above ?? 0 })})`);
      if (args.snaps) {
        const dir = path.join(OUT, name);
        mkdirSync(dir, { recursive: true });
        for (const t of [64, 65, 66, 71, 72.5, 74]) {
          const url = await p.ev(`bench.snap(${t}, ${JSON.stringify({ speed: v.speed ?? 1, size: v.size ?? 1, noise: v.noise ?? 0 })})`);
          writeFileSync(path.join(dir, `t${String(t).replace('.', '_')}.jpg`), Buffer.from(url.split(',')[1], 'base64'));
        }
      }
      if (args['snaps-only']) {
        console.log(`${name}: snapshots in ${path.join(OUT, name)}`, JSON.stringify(info));
        await p.close();
        continue;
      }
      const run = await p.ev(`bench.run(${JSON.stringify({ fps: v.fps, speed: v.speed ?? 1, size: v.size ?? 1, noise: v.noise ?? 0 })})`);
      await p.close();
      const sc = score(run);
      report[name] = { variant: v, info, seconds: Math.round((Date.now() - t0) / 1000), ...sc, summary: run.summary };
      writeFileSync(path.join(OUT, `run-${name}.json`), JSON.stringify(run));
      console.log(`${name}: ${sc.passed}/${sc.total} checks (${report[name].seconds} s)`);
      for (const c of sc.checks.filter((c) => !c.pass || args.verbose)) console.log(`   ${c.pass ? '·' : '✗'} ${c.name} — ${c.info}`);
    }
  } finally {
    if (b.logs.length) console.log(`page errors:\n  ${[...new Set(b.logs)].slice(0, 10).join('\n  ')}`);
    b.close();
    server.close();
  }
  writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  const all = Object.values(report);
  console.log(`\n${all.reduce((n, r) => n + r.passed, 0)}/${all.reduce((n, r) => n + r.total, 0)} checks passed across ${all.length} variant(s)`);
}

const TAKES = path.join(ROOT, '.cache', 'movement-takes.nosync');

/**
 * record: a page for webcam takes (http://localhost:8825 in your own Chrome): it shows each instruction of
 * scripts/movement-bench/protocol.js in turn and saves the take here, never anywhere else: the video (to watch)
 * and 15 frames a second as JPEGs (what the analysis reads, so every re-test sees exactly the same pictures).
 */
async function record() {
  mkdirSync(TAKES, { recursive: true });
  const RPORT = 8825;
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, body) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    const takeId = (u.searchParams.get('take') ?? '').replace(/[^0-9TZ-]/g, '');
    if (req.method === 'POST' && (u.pathname === '/frame' || u.pathname === '/save')) {
      if (!takeId) return send(400, { error: 'no take' });
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const dir = path.join(TAKES, takeId);
      mkdirSync(dir, { recursive: true });
      if (u.pathname === '/frame') {
        const i = Number(u.searchParams.get('i'));
        const t = Number(u.searchParams.get('t'));
        if (!Number.isInteger(i) || !Number.isFinite(t)) return send(400, { error: 'bad frame' });
        writeFileSync(path.join(dir, `${String(i).padStart(5, '0')}_${t.toFixed(3)}.jpg`), Buffer.concat(chunks));
        return send(200, { ok: true });
      }
      const meta = JSON.parse(decodeURIComponent(String(req.headers['x-meta'] ?? '%7B%7D')));
      const ext = /mp4/.test(req.headers['content-type'] ?? '') ? 'mp4' : 'webm';
      writeFileSync(path.join(dir, `video.${ext}`), Buffer.concat(chunks));
      writeFileSync(path.join(dir, 'take.json'), JSON.stringify(meta, null, 1));
      console.log(`saved take ${takeId}: ${meta.frames} frames, ${meta.condition}`);
      return send(200, { ok: true, file: `.cache/movement-takes.nosync/${takeId}` });
    }
    let file = null;
    if (u.pathname === '/') file = path.join(ROOT, 'scripts', 'movement-bench', 'takes.html');
    if (u.pathname === '/bench/protocol.js') file = path.join(ROOT, 'scripts', 'movement-bench', 'protocol.js');
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] }).end(readFileSync(file));
  });
  await new Promise((r) => server.listen(RPORT, '127.0.0.1', r));
  console.log(`Open http://localhost:${RPORT} in Chrome and follow the card. Takes go to ${TAKES}. Ctrl+C when done.`);
  await new Promise(() => {});
}

/** takes: every saved webcam take, read frame by frame by the app's detection and checked step by step. */
async function takes() {
  const ids = existsSync(TAKES) ? readdirSync(TAKES).filter((d) => existsSync(path.join(TAKES, d, 'take.json'))).sort() : [];
  if (!ids.length) throw new Error(`no takes in ${TAKES}: record some first (node scripts/movement-bench.mjs record)`);
  const server = await serve();
  const b = await browser();
  const report = {};
  try {
    for (const id of ids) {
      const meta = JSON.parse(readFileSync(path.join(TAKES, id, 'take.json'), 'utf8'));
      const frames = readdirSync(path.join(TAKES, id)).filter((f) => /^\d{5}_[\d.]+\.jpg$/.test(f)).sort().map((f) => ({ url: `/takes/${id}/${f}`, t: Number(f.slice(6, -4)) }));
      const p = await b.page(`http://127.0.0.1:${PORT}/`);
      const run = await p.ev(`bench.runFrames(${JSON.stringify({ frames, steps: meta.steps })})`);
      await p.close();
      const sc = score(run, { human: true });
      report[id] = { condition: meta.condition, frames: frames.length, ...sc, summary: run.summary };
      writeFileSync(path.join(OUT, `take-${id}.json`), JSON.stringify(run));
      console.log(`${id} (${meta.condition}): ${sc.passed}/${sc.total} checks`);
      for (const c of sc.checks.filter((c) => !c.pass || args.verbose)) console.log(`   ${c.pass ? '·' : '✗'} ${c.name} — ${c.info}`);
    }
  } finally {
    b.close();
    server.close();
  }
  writeFileSync(path.join(OUT, 'takes-report.json'), JSON.stringify(report, null, 1));
}

/**
 * replay: the saved runs (synthetic and takes) through the current movement.js without rendering or reading the
 * pictures again: the tracker alone, in a second. Use it to tune; then run the real thing to confirm.
 */
async function replay() {
  const { MovementTracker } = await import('../public/js/movement.js');
  const files = readdirSync(OUT).filter((f) => /^(run|take)-.+\.json$/.test(f)).sort();
  let passed = 0, total = 0;
  for (const f of files) {
    const run = JSON.parse(readFileSync(path.join(OUT, f), 'utf8'));
    if (!run.frames?.[0]?.raw) {
      console.log(`${f}: no raw frames (rerun it)`);
      continue;
    }
    const tr = new MovementTracker();
    for (const fr of run.frames) {
      const r = tr.push(structuredClone(fr.raw));
      fr.posture = r?.posture ?? null;
      fr.lean = r?.lean ?? null;
    }
    run.summary = tr.summary();
    const sc = score(run, { human: f.startsWith('take-') });
    passed += sc.passed;
    total += sc.total;
    console.log(`${f}: ${sc.passed}/${sc.total}`);
    for (const c of sc.checks.filter((c) => !c.pass || args.verbose)) console.log(`   ${c.pass ? '·' : '✗'} ${c.name} — ${c.info}`);
  }
  console.log(`\n${passed}/${total} checks`);
}

/**
 * sweep: the replay with one setting of movement.js changed at a time, over a range, to see how far each value can
 * move before checks start to fail (3D runs, and each webcam take on its own).
 */
async function sweep() {
  const { MovementTracker, DEFAULTS } = await import('../public/js/movement.js');
  const files = readdirSync(OUT).filter((f) => /^(run|take)-.+\.json$/.test(f)).sort();
  const runs = files.map((f) => ({ f, run: JSON.parse(readFileSync(path.join(OUT, f), 'utf8')) })).filter(({ run }) => run.frames?.[0]?.raw);
  const takes = runs.filter(({ f }) => f.startsWith('take-')).map(({ f }) => f);
  const check = (options) => {
    const out = { synthetic: [0, 0] };
    for (const { f, run: saved } of runs) {
      const run = structuredClone(saved);
      const tr = new MovementTracker(options);
      for (const fr of run.frames) {
        const r = tr.push(fr.raw);
        fr.posture = r?.posture ?? null;
        fr.lean = r?.lean ?? null;
      }
      run.summary = tr.summary();
      const sc = score(run, { human: f.startsWith('take-') });
      const key = f.startsWith('take-') ? f : 'synthetic';
      out[key] ??= [0, 0];
      out[key][0] += sc.passed;
      out[key][1] += sc.total;
      out.failed ??= new Set();
      for (const c of sc.checks.filter((c) => !c.pass)) out.failed.add(`${f.replace('.json', '')}: ${c.name}`);
    }
    return out;
  };
  // --detail: which checks a value fails or passes that the app's value does not
  const diff = (r, base) => {
    if (!args.detail) return '';
    const lost = [...r.failed].filter((x) => !base.failed.has(x));
    const won = [...base.failed].filter((x) => !r.failed.has(x));
    return [...lost.map((x) => `\n      ✗ ${x}`), ...won.map((x) => `\n      ✓ ${x}`)].join('');
  };
  const RANGES = [
    ['away.yaw', [12, 15, 18, 20, 22, 25, 30]],
    ['away.down', [10, 12, 14, 16, 18, 20, 24]],
    ['away.up', [15, 20, 25, 30, 35]],
    ['away.leaning', [0, 6, 12, 18, 24]],
    ['away.enter', [0.4, 0.6, 0.8, 1.0, 1.2, 1.6]],
    ['lean.closer', [0.8, 0.84, 0.88, 0.92, 0.95]],
    ['lean.farther', [1.05, 1.08, 1.13, 1.18, 1.25]],
    ['lean.enter', [0.5, 0.75, 1.0, 1.5, 2.0]],
    ['nod.min', [3, 4, 5, 6, 7, 8]],
    ['shake.min', [4, 5, 6, 8, 10]],
    ['windowSeconds', [20, 30, 60, 120, 240]],
    ['baselineSeconds', [1, 2, 3, 5]],
  ];
  const fmt = (r) => `${String(r[0]).padStart(3)}/${r[1]}`;
  const head = takes.map((t, i) => `take ${i + 1}`.padStart(9)).join('');
  console.log(`setting            value   3D runs${head}`);
  const base = check({});
  console.log(`(as in the app)            ${fmt(base.synthetic)}${takes.map((t) => fmt(base[t]).padStart(9)).join('')}`);
  for (const [name, values] of RANGES) {
    const [group, key] = name.includes('.') ? name.split('.') : [null, name];
    const current = group ? DEFAULTS[group][key] : DEFAULTS[key];
    for (const v of values) {
      const options = group ? { [group]: { [key]: v } } : { [key]: v };
      const r = check(options);
      console.log(`${name.padEnd(18)} ${String(v).padStart(5)}${v === current ? '*' : ' '}  ${fmt(r.synthetic)}${takes.map((t) => fmt(r[t]).padStart(9)).join('')}${diff(r, base)}`);
    }
  }
  console.log(`\n* the app's value; takes in time order: ${takes.join(', ')}`);
}

/** probe: how often hands are found in part of a take, with given detection settings (--take, --from, --to, --conf or --vision='[{…}]'). */
async function probe() {
  const id = readdirSync(TAKES).filter((d) => existsSync(path.join(TAKES, d, 'take.json'))).sort()[Number(args.take ?? 0)];
  const all = readdirSync(path.join(TAKES, id)).filter((f) => /^\d{5}_[\d.]+\.jpg$/.test(f)).sort().map((f) => ({ url: `/takes/${id}/${f}`, t: Number(f.slice(6, -4)) }));
  const frames = all.filter((f) => f.t >= Number(args.from ?? 0) && f.t <= Number(args.to ?? 1e9));
  const server = await serve();
  const b = await browser();
  try {
    const settings = args.vision ? JSON.parse(String(args.vision)) : String(args.conf ?? '0.5').split(',').map((c) => ({ handConfidence: Number(c) }));
    for (const vo of settings) {
      const p = await b.page(`http://127.0.0.1:${PORT}/`);
      const run = await p.ev(`bench.runFrames(${JSON.stringify({ frames, steps: [], visionOptions: vo })})`);
      await p.close();
      const line = run.frames.map((f) => (f.hands.length ? (f.hands.some((h) => h.pointing) ? 'P' : String(f.hands.length)) : '.')).join('');
      const withHands = run.frames.filter((f) => f.hands.length);
      const others = withHands.flatMap((f) => f.raw.hands.map((h) => h.fingers?.others).filter((x) => x != null)).sort((a, b) => a - b);
      console.log(`${JSON.stringify(vo)}: hands in ${withHands.length}/${run.frames.length} frames, pointing in ${withHands.filter((f) => f.hands.some((h) => h.pointing)).length}, median other-finger straightness ${others.length ? others[others.length >> 1].toFixed(2) : '-'}`);
      if (!args.quiet) for (let i = 0; i < line.length; i += 75) console.log(`  ${run.frames[i].t.toFixed(1).padStart(6)} ${line.slice(i, i + 75)}`);
    }
  } finally {
    b.close();
    server.close();
  }
}

if (mode === 'synthetic') await synthetic();
else if (mode === 'probe') await probe();
else if (mode === 'replay') await replay();
else if (mode === 'sweep') await sweep();
else if (mode === 'record') await record();
else if (mode === 'takes') await takes();
else throw new Error(`unknown mode ${mode} (synthetic, replay, record, takes)`);
process.exit(0);
