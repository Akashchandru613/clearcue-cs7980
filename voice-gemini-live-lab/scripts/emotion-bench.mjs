// How well the facial-expression estimate (public/js/face-emotion.js) matches labelled emotions, on the RAVDESS
// videos of actors speaking (Livingstone & Russo 2018, CC BY-NC-SA 4.0, zenodo.org/records/1188976; kept in
// .cache, never committed). Two steps:
//
//   node scripts/emotion-bench.mjs extract <Actor_01 dir> ...   MediaPipe Face Landmarker over each clip, 10 frames
//                                                               a second (headless Chrome), all 52 blendshapes, to
//                                                               .cache/ravdess.nosync/blendshapes.json (resumable)
//   node scripts/emotion-bench.mjs eval [--fit]                 accuracy of the app's model per expression, as the app
//                                                               runs it (resting face learned during a "session" of
//                                                               the actor's clips in random order); --fit fits the
//                                                               model again, tested on actors it was not fitted on
//                                                               (leave one actor out: the fair number), and writes
//                                                               the weights fitted on all actors to
//                                                               test-output/emotion-bench/fitted-model.json
//   node scripts/emotion-bench.mjs sweep [--quantile=0.3]       leave one actor out, as --fit, with other values of the
//                                                               app's settings (preference for neutral, resting face,
//                                                               label hold), to see how much each choice matters; the
//                                                               24 fitted models are kept in test-output/emotion-bench
//                                                               (fold-models-q<quantile>.json) and reused
//
// RAVDESS file names: modality-channel-emotion-intensity-statement-repetition-actor.mp4; emotion 01 neutral,
// 02 calm (counted as neutral here), 03 happy, 04 sad, 05 angry, 06 fearful, 07 disgust, 08 surprised.
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODEL, EMOTION_KEYS, EMOTIONS, EmotionEstimator, FEATURES, classify, compileModel, features } from '../public/js/face-emotion.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, '.cache/ravdess.nosync/blendshapes.json');
const OUT = path.join(ROOT, 'test-output', 'emotion-bench');
mkdirSync(OUT, { recursive: true });
const [cmd, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const RAVDESS = { '01': 'neutral', '02': 'neutral', '03': 'happy', '04': 'sad', '05': 'angry', '06': 'fearful', '07': 'disgusted', '08': 'surprised' };
const STEP = 0.1;

if (cmd === 'extract') await extract(rest.filter((a) => !a.startsWith('--')));
else if (cmd === 'eval') evaluate();
else if (cmd === 'sweep') sweep();
else throw new Error('usage: node scripts/emotion-bench.mjs extract <Actor dirs> | eval [--fit] | sweep [--quantile=0.3] [--only-default]');

// ---- extract ----------------------------------------------------------------------------------------------------
async function extract(dirs) {
  const db = existsSync(DATA) ? JSON.parse(readFileSync(DATA, 'utf8')) : { step: STEP, clips: [] };
  const done = new Set(db.clips.map((c) => c.file));
  // the video-only copies (modality 02): the same frames as the audio-visual ones
  const files = dirs.flatMap((d) => readdirSync(d).filter((f) => /^02-01-\d\d-\d\d-\d\d-\d\d-\d\d\.mp4$/.test(f)).map((f) => path.join(d, f))).filter((f) => !done.has(path.basename(f)));
  console.log(`${files.length} clips to extract (${done.size} already done)`);
  if (!files.length) return;
  const MODEL = path.join(ROOT, '.cache/mediapipe/face_landmarker.task');
  const PORT = 8818;
  const DEBUG = 9498;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x').pathname;
    let file = null;
    if (u === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>emotion bench</title><body></body>');
    if (u.startsWith('/vendor/mediapipe/')) file = path.join(ROOT, 'node_modules/@mediapipe/tasks-vision', u.slice('/vendor/mediapipe/'.length));
    if (u === '/model.task') file = MODEL;
    if (u === '/face-emotion.js') file = path.join(ROOT, 'public/js/face-emotion.js');
    const m = /^\/media\/(\d+)$/.exec(u);
    if (m) file = files[Number(m[1])];
    if (!file || !existsSync(file)) return res.writeHead(404).end();
    const size = statSync(file).size;
    const type = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' }[path.extname(file)] ?? (m ? 'video/mp4' : 'application/octet-stream');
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
  const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-emotion-'))}`, '--no-first-run', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
  process.on('exit', () => {
    try { chrome.kill('SIGKILL'); } catch {}
    server.close();
  });
  const { WebSocket } = await import('ws');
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
    window.geometry = (await import('/face-emotion.js')).geometry;
    return true;
  })()`);
  const t0 = Date.now();
  for (const [n, file] of files.entries()) {
    const series = await ev(`(async () => {
      const v = document.createElement('video'); v.muted = true; v.src = '/media/${n}'; v.preload = 'auto';
      await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = () => j(new Error('cannot load video')); });
      const c = document.createElement('canvas'); c.width = 960; c.height = Math.round(960 * v.videoHeight / v.videoWidth); const g = c.getContext('2d');
      const out = [];
      for (let t = 0; t < v.duration - 0.05; t += ${STEP}) {
        v.currentTime = t;
        await new Promise((r) => { v.onseeked = r; setTimeout(r, 3000); });
        g.drawImage(v, 0, 0, c.width, c.height);
        window.ts += 100;
        const r = window.lm.detectForVideo(c, window.ts);
        const cats = r.faceBlendshapes?.[0]?.categories;
        const s = cats ? Object.fromEntries(cats.filter((x) => x.categoryName !== '_neutral').map((x) => [x.categoryName, Math.round(x.score * 1000) / 1000])) : null;
        if (s) s._geo = window.geometry(r.faceLandmarks?.[0], c.width / c.height)?.map((v) => Math.round(v * 10000) / 10000) ?? null;
        out.push(s);
      }
      return { duration: v.duration, frames: out };
    })()`);
    const [, , emo, intensity, statement, rep, actor] = path.basename(file, '.mp4').split('-');
    db.clips.push({ file: path.basename(file), actor: Number(actor), emotion: RAVDESS[emo], calm: emo === '02', intensity: intensity === '02' ? 'strong' : 'normal', statement: Number(statement), rep: Number(rep), duration: series.duration, frames: series.frames });
    if ((n + 1) % 10 === 0 || n === files.length - 1) {
      writeFileSync(DATA, JSON.stringify(db));
      const per = (Date.now() - t0) / (n + 1);
      console.log(`${n + 1}/${files.length} clips · ${(per / 1000).toFixed(1)} s each · ${Math.round(((files.length - n - 1) * per) / 60000)} min left`);
    }
  }
  process.exit(0);
}

// ---- eval -------------------------------------------------------------------------------------------------------
function evaluate() {
  const db = JSON.parse(readFileSync(DATA, 'utf8'));
  const clips = db.clips;
  const actors = [...new Set(clips.map((c) => c.actor))].sort((a, b) => a - b);
  const faceFrames = clips.flatMap((c) => c.frames).filter(Boolean).length;
  const allFrames = clips.flatMap((c) => c.frames).length;
  console.log(`${clips.length} clips from ${actors.length} actors (${actors.join(', ')}); face found in ${((faceFrames / allFrames) * 100).toFixed(1)}% of ${allFrames} frames`);
  const counts = Object.fromEntries(EMOTION_KEYS.map((e) => [e, clips.filter((c) => c.emotion === e).length]));
  console.log('clips per expression:', JSON.stringify(counts));

  const report = {};
  // the app's model was fitted on these clips: an optimistic number; the fair one is --fit (an actor left out)
  report.shipped = runSessions(clips, actors, () => DEFAULT_MODEL, `the app's model (${DEFAULT_MODEL.name}; fitted on these clips, so optimistic), resting face learned in the session`);
  if (flags.has('--fit')) {
    // trained on the other actors, tested on this one: what a new face (a student) would get
    const nb = Number(process.env.NEUTRAL_BIAS ?? DEFAULT_MODEL.neutralBias ?? 0);
    const fitFor = (actor) => ({ ...fitModel(clips.filter((c) => c.actor !== actor)), neutralBias: nb });
    report.fit = runSessions(clips, actors, fitFor, 'linear model fitted on the other actors, resting face learned in the session');
    report.fitCalibrated = runCalibrated(clips, actors, fitFor, 'linear model fitted on the other actors, resting face from neutral clips');
    const all = fitModel(clips);
    writeFileSync(path.join(OUT, 'fitted-model.json'), JSON.stringify(all, null, 1));
    console.log(`\nmodel fitted on all ${actors.length} actors → test-output/emotion-bench/fitted-model.json`);
  }
  writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
}

/** A seeded random order (the same each run). */
function shuffled(arr, seed) {
  const a = [...arr];
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** As the app runs it: one "session" per actor, the clips in random order, the resting face learned as it goes.
 * A clip's answer is the expression with the highest mean (smoothed) probability over the clip after its first
 * half second; "shown" is the expression the app showed for most of the clip. */
function runSessions(clips, actors, modelFor, title) {
  return printScores(sessionRows(clips, actors, modelFor).rows, title);
}

/** The clip answers of runSessions, with the estimator's options, and how often the shown label changed. */
function sessionRows(clips, actors, modelFor, estOpts = {}) {
  const rows = [];
  let changes = 0;
  let seconds = 0;
  for (const actor of actors) {
    const est = new EmotionEstimator({ model: modelFor(actor), ...estOpts });
    let t = 0;
    for (const clip of shuffled(clips.filter((c) => c.actor === actor), actor * 7919)) {
      const sum = EMOTION_KEYS.map(() => 0);
      const shown = Object.fromEntries(EMOTION_KEYS.map((e) => [e, 0]));
      let n = 0;
      clip.frames.forEach((s, i) => {
        const r = est.push(s, t);
        t += STEP;
        if (!r || !r.probs || i * STEP < 0.5) return;
        EMOTION_KEYS.forEach((e, k) => (sum[k] += r.probs[e]));
        shown[r.emotion]++;
        n++;
      });
      if (!n) continue; // still learning the resting face (the session's first seconds)
      rows.push({ clip, guess: EMOTION_KEYS[sum.indexOf(Math.max(...sum))], shown: EMOTION_KEYS.reduce((a, e) => (shown[e] > shown[a] ? e : a), 'neutral') });
    }
    changes += Math.max(0, est.segments.length - 1);
    seconds += t;
  }
  return { rows, changesPerMinute: (changes / seconds) * 60 };
}

/** With the resting face given: the median of each movement over the actor's neutral clips. */
function runCalibrated(clips, actors, modelFor, title) {
  const rows = [];
  for (const actor of actors) {
    const mine = clips.filter((c) => c.actor === actor);
    const base = median(mine.filter((c) => c.emotion === 'neutral' && !c.calm).flatMap((c) => c.frames).filter(Boolean).map(features));
    const compiled = compileModel(modelFor(actor));
    for (const clip of mine) {
      const sum = EMOTION_KEYS.map(() => 0);
      clip.frames.forEach((s, i) => {
        if (!s || i * STEP < 0.5) return;
        classify(compiled, features(s).map((v, f) => v - base[f])).forEach((p, k) => (sum[k] += p));
      });
      rows.push({ clip, guess: EMOTION_KEYS[sum.indexOf(Math.max(...sum))] });
    }
  }
  return printScores(rows, title);
}

function median(rows) {
  return FEATURES.map((_, f) => {
    const col = rows.map((r) => r[f]).sort((a, b) => a - b);
    return col[col.length >> 1];
  });
}

function printScores(rows, title) {
  const labels = EMOTION_KEYS;
  const confusion = labels.map(() => labels.map(() => 0));
  rows.forEach((r) => confusion[labels.indexOf(r.clip.emotion)][labels.indexOf(r.guess)]++);
  const recall = labels.map((_, i) => confusion[i][i] / Math.max(1, confusion[i].reduce((a, v) => a + v, 0)));
  const accuracy = rows.filter((r) => r.guess === r.clip.emotion).length / rows.length;
  const balanced = recall.reduce((a, v) => a + v, 0) / labels.length;
  const strong = rows.filter((r) => r.clip.intensity === 'strong');
  const strongAcc = strong.filter((r) => r.guess === r.clip.emotion).length / Math.max(1, strong.length);
  const shownRows = rows.filter((r) => r.shown);
  const shownAcc = shownRows.length ? shownRows.filter((r) => r.shown === r.clip.emotion).length / shownRows.length : null;
  console.log(`\n${title}\n  ${rows.length} clips · accuracy ${(accuracy * 100).toFixed(0)}% · balanced ${(balanced * 100).toFixed(0)}% (chance 14%) · strong-intensity clips ${(strongAcc * 100).toFixed(0)}%${shownAcc != null ? ` · shown expression ${(shownAcc * 100).toFixed(0)}%` : ''}`);
  console.log(`  ${'actual \\ guess'.padEnd(15)}${labels.map((l) => EMOTIONS[l].label.slice(0, 7).padStart(8)).join('')}   recall`);
  labels.forEach((l, i) => console.log(`  ${EMOTIONS[l].label.padEnd(15)}${confusion[i].map((v) => String(v).padStart(8)).join('')}   ${(recall[i] * 100).toFixed(0).padStart(4)}%`));
  // precision (of the clips given this label, how many had it) and F1, per expression and averaged (macro)
  const precision = labels.map((_, j) => confusion[j][j] / Math.max(1, labels.reduce((a, _, i) => a + confusion[i][j], 0)));
  const f1 = labels.map((_, i) => (precision[i] + recall[i] ? (2 * precision[i] * recall[i]) / (precision[i] + recall[i]) : 0));
  const mean = (v) => v.reduce((a, x) => a + x, 0) / v.length;
  console.log(`  ${'precision'.padEnd(15)}${precision.map((v) => `${(v * 100).toFixed(0)}%`.padStart(8)).join('')}   macro ${(mean(precision) * 100).toFixed(0)}%`);
  console.log(`  ${'F1'.padEnd(15)}${f1.map((v) => `${(v * 100).toFixed(0)}%`.padStart(8)).join('')}   macro ${(mean(f1) * 100).toFixed(0)}%`);
  // the coarser question a comfort score asks: warm (happy), neutral (neutral, surprised), tense (the rest)
  const group = (e) => (e === 'happy' ? 'warm' : e === 'neutral' || e === 'surprised' ? 'neutral' : 'tense');
  const groups = ['warm', 'neutral', 'tense'];
  const grouped = groups.map(() => groups.map(() => 0));
  rows.forEach((r) => grouped[groups.indexOf(group(r.clip.emotion))][groups.indexOf(group(r.guess))]++);
  const groupedAcc = groups.reduce((a, _, i) => a + grouped[i][i], 0) / rows.length;
  console.log(`  warm / neutral / tense: accuracy ${(groupedAcc * 100).toFixed(0)}% · rows actual, columns guess ${JSON.stringify(grouped)}`);
  // per actor: how much one face differs from the next
  const perActor = [...new Set(rows.map((r) => r.clip.actor))].map((a) => {
    const mine = rows.filter((r) => r.clip.actor === a);
    return mine.filter((r) => r.guess === r.clip.emotion).length / mine.length;
  });
  console.log(`  per actor: ${(Math.min(...perActor) * 100).toFixed(0)}% to ${(Math.max(...perActor) * 100).toFixed(0)}%`);
  return {
    title, clips: rows.length, accuracy, balanced, strongAccuracy: strongAcc, shownAccuracy: shownAcc,
    recall: Object.fromEntries(labels.map((l, i) => [l, recall[i]])),
    precision: Object.fromEntries(labels.map((l, i) => [l, precision[i]])),
    f1: Object.fromEntries(labels.map((l, i) => [l, f1[i]])),
    macroPrecision: mean(precision), macroRecall: balanced, macroF1: mean(f1),
    labels, confusion, groups, grouped, groupedAccuracy: groupedAcc, perActor,
  };
}

/** Multinomial logistic regression on the movements above the resting face (learned as in the app: a low quantile
 * of each movement over the actor's frames), neutral as the reference class (score 0), every expression weighted the
 * same, L2-regularised; features scaled to unit spread while fitting (Adam), the weights scaled back. The result has
 * the same form as DEFAULT_MODEL in public/js/face-emotion.js. */
export function fitModel(clips, { lambda = Number(process.env.FIT_LAMBDA ?? 0.1), epochs = 300, quantile = new EmotionEstimator().quantile } = {}) {
  const X = [];
  const Y = [];
  const q = quantile;
  for (const actor of new Set(clips.map((c) => c.actor))) {
    const mine = clips.filter((c) => c.actor === actor);
    const rowsAll = mine.flatMap((c) => c.frames).filter(Boolean).map(features);
    const base = FEATURES.map((_, f) => {
      const col = rowsAll.map((r) => r[f]).sort((a, b) => a - b);
      return col[Math.round(q * (col.length - 1))];
    });
    for (const c of mine) c.frames.forEach((s, i) => {
      if (!s || i * STEP < 0.5) return;
      X.push(features(s).map((v, f) => v - base[f]));
      Y.push(EMOTION_KEYS.indexOf(c.emotion));
    });
  }
  const K = EMOTION_KEYS.length;
  const F = FEATURES.length;
  const sd = FEATURES.map((_, f) => {
    const m = X.reduce((a, x) => a + x[f], 0) / X.length;
    return Math.max(1e-4, Math.sqrt(X.reduce((a, x) => a + (x[f] - m) ** 2, 0) / X.length));
  });
  const Z = X.map((x) => x.map((v, f) => v / sd[f]));
  const freq = EMOTION_KEYS.map((_, k) => Y.filter((y) => y === k).length);
  const cw = freq.map((n) => (n ? Y.length / (K * n) : 0));
  // parameters: rows 1..K-1 (neutral fixed at 0); Adam
  const W = Array.from({ length: K }, () => new Float64Array(F + 1)); // last column: bias
  const m1 = Array.from({ length: K }, () => new Float64Array(F + 1));
  const m2 = Array.from({ length: K }, () => new Float64Array(F + 1));
  const lr = 0.05;
  for (let epoch = 1; epoch <= epochs; epoch++) {
    const g = Array.from({ length: K }, () => new Float64Array(F + 1));
    for (let i = 0; i < Z.length; i++) {
      const z = Z[i];
      const logit = W.map((w, k) => (k === 0 ? 0 : w.reduce((s, v, f) => s + v * (f < F ? z[f] : 1), 0)));
      const mx = Math.max(...logit);
      const ex = logit.map((v) => Math.exp(v - mx));
      const sum = ex.reduce((a, v) => a + v, 0);
      for (let k = 1; k < K; k++) {
        const e = (cw[Y[i]] * (ex[k] / sum - (Y[i] === k ? 1 : 0))) / Z.length;
        for (let f = 0; f < F; f++) g[k][f] += e * z[f];
        g[k][F] += e;
      }
    }
    for (let k = 1; k < K; k++) {
      for (let f = 0; f <= F; f++) {
        const grad = g[k][f] + (f < F ? lambda * W[k][f] : 0);
        m1[k][f] = 0.9 * m1[k][f] + 0.1 * grad;
        m2[k][f] = 0.999 * m2[k][f] + 0.001 * grad * grad;
        W[k][f] -= (lr * (m1[k][f] / (1 - 0.9 ** epoch))) / (Math.sqrt(m2[k][f] / (1 - 0.999 ** epoch)) + 1e-8);
      }
    }
  }
  const weights = {};
  EMOTION_KEYS.slice(1).forEach((e, i) => {
    const k = i + 1;
    weights[e] = { bias: Math.round(W[k][F] * 1000) / 1000 };
    FEATURES.forEach((f, j) => {
      const w = W[k][j] / sd[j];
      if (Math.abs(W[k][j]) >= 0.005) weights[e][f] = Number(w.toPrecision(4));
    });
  });
  return { name: `linear, fitted on RAVDESS actors ${[...new Set(clips.map((c) => c.actor))].join(', ')}`, weights };
}

// ---- sweep ------------------------------------------------------------------------------------------------------
/** Leave one actor out with other settings. The resting-face quantile is also used when fitting, so each quantile
 * has its own 24 models; the other settings only change how the app runs the same models. */
function sweep() {
  const opt = Object.fromEntries(rest.filter((a) => a.startsWith('--') && a.includes('=')).map((a) => a.slice(2).split('=')));
  const quantile = Number(opt.quantile ?? 0.3);
  const { clips } = JSON.parse(readFileSync(DATA, 'utf8'));
  const actors = [...new Set(clips.map((c) => c.actor))].sort((a, b) => a - b);
  const cache = path.join(OUT, `fold-models-q${quantile}.json`);
  let folds = existsSync(cache) ? JSON.parse(readFileSync(cache, 'utf8')) : null;
  if (!folds || actors.some((a) => !folds[a])) {
    folds = {};
    const t0 = Date.now();
    for (const a of actors) {
      folds[a] = fitModel(clips.filter((c) => c.actor !== a), { quantile });
      console.log(`  fitted without actor ${a} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    }
    writeFileSync(cache, JSON.stringify(folds));
  }
  const labels = EMOTION_KEYS;
  const group = (e) => (e === 'happy' ? 'warm' : e === 'neutral' || e === 'surprised' ? 'neutral' : 'tense');
  const line = (name, bias, estOpts) => {
    const { rows, changesPerMinute } = sessionRows(clips, actors, (a) => ({ ...folds[a], neutralBias: bias }), { quantile, ...estOpts });
    const conf = labels.map(() => labels.map(() => 0));
    rows.forEach((r) => conf[labels.indexOf(r.clip.emotion)][labels.indexOf(r.guess)]++);
    const recall = labels.map((_, i) => conf[i][i] / Math.max(1, conf[i].reduce((a, v) => a + v, 0)));
    const precision = labels.map((_, j) => conf[j][j] / Math.max(1, labels.reduce((a, _, i) => a + conf[i][j], 0)));
    const f1 = labels.map((_, i) => (precision[i] + recall[i] ? (2 * precision[i] * recall[i]) / (precision[i] + recall[i]) : 0));
    const mean = (v) => v.reduce((a, x) => a + x, 0) / v.length;
    const acc = rows.filter((r) => r.guess === r.clip.emotion).length / rows.length;
    const notNeutral = rows.filter((r) => r.guess !== 'neutral');
    const wrongExpr = notNeutral.filter((r) => r.guess !== r.clip.emotion).length / Math.max(1, rows.length);
    const neutralRows = rows.filter((r) => r.clip.emotion === 'neutral');
    const neutralAsTense = neutralRows.filter((r) => group(r.guess) === 'tense').length / Math.max(1, neutralRows.length);
    const shownAcc = rows.filter((r) => r.shown === r.clip.emotion).length / rows.length;
    const pct = (v) => `${(v * 100).toFixed(0)}%`.padStart(5);
    console.log(`  ${name.padEnd(34)}${pct(acc)}  ${pct(mean(recall))}  ${pct(mean(precision))}  ${mean(f1).toFixed(2).padStart(5)}  ${pct(recall[0])}  ${pct(neutralAsTense)}       ${pct(wrongExpr)}        ${pct(shownAcc)}   ${changesPerMinute.toFixed(1).padStart(5)}   ${rows.length}`);
  };
  console.log(`leave one actor out, ${actors.length} actors, ${clips.length} clips; resting face = ${quantile} quantile`);
  console.log(`  ${'setting'.padEnd(34)}  acc  recall  prec    F1  neutral  neutral->tense  wrong expression  shown  changes/min  clips`);
  line('as in the app', 0.5, {});
  if (flags.has('--only-default')) return;
  console.log('  preference for neutral');
  for (const b of [0, 0.25, 0.75, 1, 1.5]) line(`  +${b}`, b, {});
  console.log('  resting face: window (s)');
  for (const w of [30, 60, 180]) line(`  last ${w} s`, 0.5, { windowSeconds: w });
  console.log('  resting face: learned in (s)');
  for (const l of [1, 2, 5]) line(`  ${l} s`, 0.5, { baselineSeconds: l });
  console.log('  label hold (s)');
  for (const h of [0, 0.4, 1.2, 1.6]) line(`  ${h} s`, 0.5, { holdSeconds: h });
  console.log('  smoothing (s)');
  for (const sm of [0.25, 1]) line(`  ${sm} s`, 0.5, { smoothSeconds: sm });
}
