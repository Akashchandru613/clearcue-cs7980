// The student's facial-expression estimate (and, on the same camera frames, their movements) in the real app, offline: the mock Live server (no paid service), and a
// camera that shows labelled clips of an actor (RAVDESS: neutral, then happy, then neutral, then surprised). Checks:
// the live label appears and follows the face (happy, then back to neutral), every change is in the evidence and sent to the embedding page,
// the session's timeline and totals are stored, the saved recording carries the timeline, and the Evidence tab
// shows it (with a strip under the reopened video). Recordings go to a temporary folder, not recordings/.
//
//   node tests/e2e/expression-e2e.mjs [--actor=.cache/ravdess.nosync/Actor_01]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-output', 'expression-e2e');
mkdirSync(OUT, { recursive: true });
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const ACTOR = path.resolve(ROOT, String(args.actor ?? '.cache/ravdess.nosync/Actor_01'));
if (!existsSync(ACTOR)) throw new Error(`no RAVDESS actor folder at ${ACTOR} (see scripts/emotion-bench.mjs)`);
const actor = path.basename(ACTOR).split('_')[1];
const PORT = 8819;
const MOCK = 8820;
const DEBUG = 9499;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)} s]`, ...m);

// the clips, played one after another as the camera (strong intensity; RAVDESS names: …-emotion-intensity-statement-rep-actor)
const clip = (emotion, intensity, statement, rep) => `02-01-${emotion}-${intensity}-${statement}-${rep}-${actor}.mp4`;
const PLAN = [
  ['neutral', clip('01', '01', '01', '01')],
  ['neutral', clip('01', '01', '02', '01')],
  ['neutral', clip('01', '01', '01', '02')],
  ['happy', clip('03', '02', '01', '01')],
  ['happy', clip('03', '02', '02', '01')],
  ['neutral', clip('01', '01', '02', '02')],
  ['surprised', clip('08', '02', '01', '01')],
  ['surprised', clip('08', '02', '02', '01')],
];
// served same-origin through the recordings route, from a temporary recordings folder
const REC = mkdtempSync(path.join(tmpdir(), 'vll-expr-rec-'));
const urls = PLAN.map(([, f], i) => {
  const name = `2000-01-01T00-00-00-000Z-e0000${i}`;
  symlinkSync(path.join(ACTOR, f), path.join(REC, `${name}.mp4`));
  // a recording link needs its record and token (recordings.js)
  const token = `${'e'.repeat(31)}${i}`;
  const file = `/recordings/${name}.mp4?t=${token}`;
  writeFileSync(path.join(REC, `${name}.json`), JSON.stringify({ id: name, file, token, mime: 'video/mp4', status: 'complete', startedAt: '2000-01-01T00:00:00.000Z', meta: { testClip: true } }));
  return file;
});

const mock = spawn(process.execPath, ['tests/mock-live-server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(MOCK) }, stdio: 'ignore' });
const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), GEMINI_API_KEY: 'mock', ENV_FILE: 'tests/no-such.env', TEST_AVATAR: 'local', GEMINI_LIVE_WS_URL: `ws://127.0.0.1:${MOCK}/`, RECORDINGS_DIR: REC, ACCESS_KEY: '' }, stdio: 'ignore' });
const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-expr-'))}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-fake-ui-for-media-stream', '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore' });
const cleanup = () => {
  for (const p of [chrome, server, mock]) try { p.kill('SIGKILL'); } catch {}
  try { rmSync(REC, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));

for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`http://127.0.0.1:${PORT}/api/config`)).ok) break; } catch {}
  await sleep(150);
}
let version;
for (let i = 0; i < 100 && !version; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${DEBUG}/json/version`)).json(); } catch { await sleep(150); }
}
const cdp = new WebSocket(version.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
await new Promise((r) => cdp.once('open', r));
let id = 0;
const pending = new Map();
const pageErrors = [];
cdp.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.id && pending.has(m.id)) (pending.get(m.id)(m), pending.delete(m.id));
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description?.split('\n')[0]);
});
const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pending.set(i, r); cdp.send(JSON.stringify({ id: i, method, params, sessionId })); });
const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
const ev = async (expression, gesture = false) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: gesture }, sessionId);
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
await send('Runtime.enable', {}, sessionId);
await send('Page.enable', {}, sessionId);
const settings = { session: { backend: 'gemini', avatarMode: 'local', vadMode: 'auto', speakerSafe: true, record: true, coach: { pace: false, face: false, expression: true, expressionLive: true } }, profileId: 'maria', tab: 'evidence' };
const inject = readFileSync(path.join(ROOT, 'scripts/demo/page-inject.js'), 'utf8').replaceAll('__SETTINGS__', JSON.stringify(settings));
await send('Page.addScriptToEvaluateOnNewDocument', { source: inject }, sessionId);
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` }, sessionId);
for (let i = 0; i < 200; i++) {
  await sleep(150);
  try { if (await ev('Boolean(window.voiceLab && window.voiceLab.rt.config)')) break; } catch {}
}
let shot = 0;
const screenshot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(path.join(OUT, `${String(++shot).padStart(2, '0')}-${name}.png`), Buffer.from(r.result.data, 'base64'));
};

/** Show one clip as the camera; resolves when it has played to the end. */
const play = (url) => ev(`(async () => {
  const v = document.createElement('video'); v.muted = true; v.src = ${JSON.stringify(url)};
  await new Promise((r, j) => { v.oncanplay = r; v.onerror = () => j(new Error('cannot load ' + ${JSON.stringify(url)})); });
  await v.play(); window.__camVideo = v;
  await new Promise((r) => (v.onended = r));
  return v.duration;
})()`, true);

// the first clip shows before the session starts, so the camera has a face from the first frame
await ev(`(async () => { const v = document.createElement('video'); v.muted = true; v.src = ${JSON.stringify(urls[0])}; await new Promise((r) => (v.oncanplay = r)); window.__camVideo = v; return true; })()`);
const started = await ev(`(async () => { document.getElementById('startBtn').click(); for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 200)); if (window.voiceLab.rt.active) return true; } return false; })()`, true);
log('session active (mock Gemini):', started);

const chips = [];
const moveChips = [];
const watch = setInterval(async () => {
  try {
    const c = await ev(`(() => { const c = document.getElementById('exprChip'); return c.hidden ? null : c.textContent; })()`);
    if (c && chips[chips.length - 1] !== c) chips.push(c);
    // the student's movements run on the same camera frames (movement.js)
    const m = await ev(`(() => { const c = document.getElementById('moveChip'); return c.hidden ? null : c.textContent; })()`);
    if (m && moveChips[moveChips.length - 1] !== m) moveChips.push(m);
  } catch {}
}, 200);
const expected = [];
for (const [i, [label, file]] of PLAN.entries()) {
  const d = await play(urls[i]);
  expected.push(`${label} ${d.toFixed(1)} s`);
  log(`camera: ${file} (${label}, ${d.toFixed(1)} s) → shown: ${chips[chips.length - 1] ?? '—'}`);
  if (label === 'happy' && i === 4) await screenshot('happy-on-stage');
}
clearInterval(watch);
const events = await ev(`window.voiceLab.evidence.events.filter((e) => /^expression/.test(e.type)).map((e) => ({ t: e.t, type: e.type, expression: e.expression, confidence: e.confidence, main: e.main }))`);
await ev(`document.getElementById('stopBtn').click()`, true);
// the recording is saved, then the list is fetched again
let rec = null;
for (let i = 0; i < 40 && !rec; i++) {
  await sleep(500);
  rec = await ev(`(async () => { const j = await (await fetch('/api/recordings')).json(); return j.recordings.find((r) => r.status === 'complete' && r.meta?.expressions) ?? null; })()`);
}
const stored = await ev(`window.voiceLab.evidence.toJSON().expressions`);
const moves = await ev(`(() => { const e = window.voiceLab.evidence.toJSON(); return { stored: e.movements ? { tracked: e.movements.seconds?.tracked, facing: e.movements.seconds?.facing, segments: e.movements.segments?.length, counts: e.movements.counts } : null, postures: e.events.filter((x) => x.type === 'posture').map((x) => x.posture), summary: e.events.filter((x) => x.type === 'movement_summary').length, tracking: e.events.filter((x) => x.type === 'face_tracking').map((x) => x.note) }; })()`);
const summaryEvents = await ev(`window.voiceLab.evidence.events.filter((e) => e.type === 'expression_summary')`);
await ev(`document.querySelector('[data-tab=evidence]').click()`);
await sleep(800);
await screenshot('evidence');
const panel = await ev(`(() => {
  const g = [...document.querySelectorAll('#panel-evidence section.group')].find((s) => /facial expression/i.test(s.querySelector('h3')?.textContent ?? ''));
  return g ? { pieces: g.querySelectorAll('.expr-timeline > span').length, legend: [...g.querySelectorAll('.expr-legend > span:nth-child(4n+2)')].map((x) => x.textContent), tile: [...document.querySelectorAll('#panel-evidence .stat')].map((s) => s.innerText.replace(/\\n/g, ': ')).find((t) => /Facial/.test(t)) } : null;
})()`);
const movePanel = await ev(`(() => {
  const g = [...document.querySelectorAll('#panel-evidence section.group')].find((s) => /movements/i.test(s.querySelector('h3')?.textContent ?? ''));
  return g ? { pieces: g.querySelectorAll('.move-band > span').length, rows: g.querySelectorAll('.move-table > span').length, tile: [...document.querySelectorAll('#panel-evidence .stat')].map((s) => s.innerText.replace(/\\n/g, ': ')).find((t) => /Facing/.test(t)) } : null;
})()`);
// reopen the video: the strip under it, with a playhead that follows playback
await ev(`(async () => { const b = [...document.querySelectorAll('#panel-evidence button')].find((x) => x.textContent === 'Play'); b?.click(); await new Promise((r) => setTimeout(r, 800)); const v = document.querySelector('#panel-evidence video'); v.muted = true; await v.play().catch(() => {}); await new Promise((r) => setTimeout(r, 2500)); return true; })()`, true);
const strip = await ev(`(() => { const v = document.querySelector('#panel-evidence video'); const t = v?.parentElement.querySelector('.expr-timeline.seek:not(.move-band)'); return t ? { pieces: t.querySelectorAll('span:not(.playhead)').length, playhead: t.querySelector('.playhead').style.left, time: v.currentTime } : null; })()`);
const moveStrip = await ev(`(() => { const v = document.querySelector('#panel-evidence video'); const t = v?.parentElement.querySelector('.move-band.seek'); return t ? { pieces: t.querySelectorAll('span:not(.playhead)').length, playhead: t.querySelector('.playhead').style.left } : null; })()`);
await screenshot('recording-strip');

const shown = events.filter((e) => e.type === 'expression').map((e) => e.expression);
log('expected:', expected.join(' · '));
log('surprise seen (not required: the model finds it in about a third of clips):', shown.includes('surprised'));
log('live label:', chips.join(' → '));
log('evidence events:', JSON.stringify(events));
log('stored summary:', JSON.stringify({ main: stored?.main, trackedSeconds: stored?.trackedSeconds, seconds: stored?.seconds, segments: stored?.segments?.length }));
log('recording meta:', JSON.stringify(rec ? { seconds: rec.seconds, expressionMain: rec.meta.expressionMain, expressions: rec.meta.expressions } : null));
log('evidence panel:', JSON.stringify(panel));
log('strip under the video:', JSON.stringify(strip));
log('movement label:', moveChips.join(' → '));
log('movements stored:', JSON.stringify(moves));
log('movements in the recording:', JSON.stringify(rec?.meta?.movement ? { segments: rec.meta.movement.segments.length, events: rec.meta.movement.events.length } : null));
log('movement panel:', JSON.stringify(movePanel), 'strip:', JSON.stringify(moveStrip));
if (pageErrors.length) log('page errors:', pageErrors.slice(0, 5));
const ok = {
  liveLabelShown: chips.some((c) => /learning/.test(c)) && chips.some((c) => /neutral/.test(c)),
  happyRecognised: shown.includes('happy') && chips.some((c) => /happy/.test(c)),
  backToNeutralAfterHappy: shown.slice(shown.indexOf('happy')).includes('neutral'),
  summaryStored: Boolean(stored?.trackedSeconds > 10 && stored.segments.length >= 3),
  summaryEvent: summaryEvents.length === 1 && summaryEvents[0].main === stored?.main,
  recordingCarriesTimeline: Boolean(rec?.meta?.expressions?.length >= 3),
  evidencePanel: Boolean(panel?.pieces >= 3 && panel.legend.length === 7 && panel.tile),
  stripUnderVideo: Boolean(strip?.pieces >= 3 && strip.playhead !== '0%' && strip.playhead !== '0'),
  movementLabelShown: moveChips.some((c) => /learning/.test(c)) && moveChips.some((c) => /Facing the patient/.test(c)),
  movementTrackedWithHands: moves.tracking.some((n) => /with hands/.test(n)),
  movementStored: Boolean(moves.stored?.tracked > 10 && moves.stored.segments >= 1 && moves.summary === 1 && moves.postures.includes('facing')),
  movementInRecording: Boolean(rec?.meta?.movement?.segments?.length),
  movementPanel: Boolean(movePanel?.pieces >= 1 && movePanel.rows >= 40 && /Facing the patient/.test(movePanel.tile ?? '')),
  movementStripUnderVideo: Boolean(moveStrip?.pieces >= 1),
  noPageErrors: pageErrors.length === 0,
};
log('RESULT', ok);
process.exit(Object.values(ok).every(Boolean) ? 0 : 1);
