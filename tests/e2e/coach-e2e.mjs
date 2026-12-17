// Real-time feedback in the real app, offline: the mock Live server (no paid service), a simulated student
// (macOS voice at a slow and a fast speed through the mic), and a camera showing a real face video.
// Checks: slow speech gets no pace prompt, fast speech gets one, a held smile gets the facial prompt, every
// prompt is in the evidence, and each learner turn carries its pace.
//
//   node tests/e2e/coach-e2e.mjs --face=<same-origin face video .mp4> --from=<seconds> --crop=x,y,w,h
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-output', 'coach-e2e');
mkdirSync(OUT, { recursive: true });
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const PORT = 8816;
const MOCK = 8817;
const DEBUG = 9496;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)} s]`, ...m);

const SPEECH = path.join(tmpdir(), 'vll-coach-speech');
mkdirSync(SPEECH, { recursive: true });
const TEXT = 'Hi Maria, it is lovely to see you this morning. Can you tell me a little about what you had for breakfast today, and whether you slept well last night?';
const WORDS = TEXT.split(/\s+/).length;
// one natural rendition, time-stretched (pitch kept) to exact speeds: macOS voices will not go below ~160 words/min
const { timeStretch } = await import('../../scripts/lib/time-stretch.mjs');
const natural = path.join(SPEECH, 'natural.wav');
if (!existsSync(natural)) {
  execFileSync('say', ['-v', 'Samantha', '-o', path.join(SPEECH, 'natural.aiff'), TEXT]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', path.join(SPEECH, 'natural.aiff'), natural]);
}
const nb = readFileSync(natural);
const di = nb.indexOf('data');
const pcm = new Float32Array((nb.readUInt32LE(di + 4) / 2) | 0).map((_, i) => nb.readInt16LE(di + 8 + i * 2) / 32768);
let a = 0;
let b = pcm.length - 1;
while (Math.abs(pcm[a]) < 0.01) a++;
while (Math.abs(pcm[b]) < 0.01) b--;
const naturalWpm = (WORDS / ((b - a) / 16000)) * 60;
const toWav = (f32) => {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + f32.length * 2, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(f32.length * 2, 40);
  const d = Buffer.alloc(f32.length * 2);
  for (let i = 0; i < f32.length; i++) d.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(f32[i] * 32767))), i * 2);
  return Buffer.concat([h, d]).toString('base64');
};
const wav = {};
for (const wpm of [120, 260]) wav[wpm] = toWav(timeStretch(pcm, naturalWpm / wpm));
console.log(`Samantha speaks the line at ${Math.round(naturalWpm)} words/min; stretched to 120 and 260`);

// the face video, served same-origin through the recordings route from a temporary recordings folder (a link
// and its record with a token, as recordings.js needs; the test's own recordings land there too, not in recordings/)
const REC = mkdtempSync(path.join(tmpdir(), 'vll-coach-rec-'));
let faceUrl = null;
let faceLink = null;
if (args.face) {
  const name = '2000-01-01T00-00-00-000Z-c0ffee';
  const token = 'c0ffee'.repeat(5) + 'c0';
  faceLink = path.join(REC, `${name}.mp4`);
  symlinkSync(path.resolve(String(args.face)), faceLink);
  faceUrl = `/recordings/${name}.mp4?t=${token}`;
  writeFileSync(path.join(REC, `${name}.json`), JSON.stringify({ id: name, file: faceUrl, token, mime: 'video/mp4', status: 'complete', startedAt: '2000-01-01T00:00:00.000Z', meta: { testClip: true } }));
}

const mock = spawn(process.execPath, ['tests/mock-live-server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(MOCK) }, stdio: 'ignore' });
const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), GEMINI_API_KEY: 'mock', ENV_FILE: 'tests/no-such.env', TEST_AVATAR: 'local', GEMINI_LIVE_WS_URL: `ws://127.0.0.1:${MOCK}/`, RECORDINGS_DIR: REC, ACCESS_KEY: '' }, stdio: 'ignore' });
const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-coach-'))}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-fake-ui-for-media-stream', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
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
const settings = { session: { backend: 'gemini', avatarMode: 'local', vadMode: 'auto', speakerSafe: true, record: false, coach: { pace: true, paceThreshold: 4.6, face: true, faceKind: 'smile' } }, profileId: 'maria', tab: 'evidence' };
const inject = readFileSync(path.join(ROOT, 'scripts/demo/page-inject.js'), 'utf8').replaceAll('__SETTINGS__', JSON.stringify(settings));
await send('Page.addScriptToEvaluateOnNewDocument', { source: inject }, sessionId);
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` }, sessionId);
for (let i = 0; i < 200; i++) {
  await sleep(150);
  try { if (await ev('Boolean(window.voiceLab && window.voiceLab.rt.config)')) break; } catch {}
}
if (faceUrl) {
  await ev(`(async () => { const v = document.createElement('video'); v.muted = true; v.src = ${JSON.stringify(faceUrl)}; v.loop = false; await new Promise((r) => (v.onloadedmetadata = r)); v.currentTime = ${Number(args.from ?? 0)}; await v.play(); window.__camVideo = v; window.__camCrop = ${JSON.stringify(args.crop ? String(args.crop).split(',').map(Number) : null)}; return v.duration; })()`, true);
  log('camera shows the face video from', args.from ?? 0, 's');
}
const started = await ev(`(async () => { document.getElementById('startBtn').click(); for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 200)); if (window.voiceLab.rt.active) return true; } return false; })()`, true);
log('session active (mock Gemini):', started);
const prompts = () => ev(`window.voiceLab.evidence.events.filter((e) => e.type === 'coach_prompt').map((e) => ({ t: e.t, kind: e.kind, text: e.text, rate: e.rate, value: e.value, neutral: e.neutral }))`);
/** Speak a line, then play Gemini's part (the mock answers typed text only): the transcript of what the student
 * said, then a short patient reply, which closes the student's turn and records its pace. */
const say = async (wpm) => {
  const d = await ev(`window.__say(${JSON.stringify(wav[wpm])})`);
  log(`student speaks at ${wpm} words/min (${d.toFixed(1)} s)`);
  await sleep(d * 1000 + 1200);
  await ev(`(() => {
    const h = window.voiceLab.handleMessage;
    h({ serverContent: { inputTranscription: { text: ${JSON.stringify(TEXT)} } } });
    h({ serverContent: { outputTranscription: { text: 'Uh... yes.' } } });
    h({ serverContent: { turnComplete: true } });
  })()`);
  await sleep(500);
};

let shot = 0;
const screenshot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(path.join(OUT, `${String(++shot).padStart(2, '0')}-${name}.png`), Buffer.from(r.result.data, 'base64'));
};

await say(120);
await say(120);
const afterSlow = await prompts();
log('prompts after slow speech:', JSON.stringify(afterSlow));
// wait out the 6 s between prompts, then speak fast; catch the prompt on screen
await sleep(6500);
const fastStart = Date.now();
const dFast = await ev(`window.__say(${JSON.stringify(wav[260])})`);
log(`student speaks at 260 words/min (${dFast.toFixed(1)} s)`);
let seen = false;
while (Date.now() - fastStart < dFast * 1000 + 1500) {
  if (!seen && (await ev(`!document.getElementById('coachToast').hidden && /slowly/.test(document.getElementById('coachToast').textContent)`))) {
    seen = true;
    log(`pace prompt on screen ${((Date.now() - fastStart) / 1000).toFixed(1)} s into the fast speech`);
    await screenshot('pace-prompt');
  }
  await sleep(150);
}
// the face: wait for the smile in the video
for (let i = 0; i < 60; i++) {
  const p = await prompts();
  if (p.some((x) => x.kind === 'face')) break;
  if (await ev(`!document.getElementById('coachToast').hidden && document.getElementById('coachToast').dataset.tone === 'good'`)) await screenshot('face-prompt');
  await sleep(500);
}
const all = await prompts();
const faceEvents = await ev(`window.voiceLab.evidence.events.filter((e) => /face_/.test(e.type)).map((e) => e.type + (e.movement ? ':' + e.movement + ' ' + e.value : '') + (e.note ? ' ' + e.note : '') + (e.message ? ' ' + e.message : ''))`);
await ev(`document.getElementById('stopBtn').click()`, true);
await sleep(1500);
const turns = await ev(`window.voiceLab.evidence.turns.filter((t) => t.role === 'learner').map((t) => ({ text: (t.text || '').slice(0, 40), pace: t.pace }))`);
const stopped = await ev(`window.voiceLab.evidence.events.filter((e) => e.type === 'face_tracking_stopped')`);
await ev(`document.querySelector('[data-tab=evidence]').click()`);
await sleep(600);
await screenshot('evidence');
const tiles = await ev(`[...document.querySelectorAll('#panel-evidence .stat')].map((s) => s.innerText.replace(/\\n/g, ': '))`);

log('all prompts:', JSON.stringify(all, null, 0));
log('face events:', faceEvents);
log('face tracking summary:', JSON.stringify(stopped));
log('learner turns:', JSON.stringify(turns));
log('evidence tiles:', tiles);
if (pageErrors.length) log('page errors:', pageErrors.slice(0, 5));
await ev(`(() => { const h = window.voiceLab.handleMessage; h({ serverContent: { inputTranscription: { text: 'fast line' } } }); h({ serverContent: { outputTranscription: { text: 'Uh.' } } }); h({ serverContent: { turnComplete: true } }); })()`);
const ok = {
  noPromptForSlowSpeech: !afterSlow.some((p) => p.kind === 'pace'),
  turnsCarryPace: turns.length >= 2 && turns.slice(0, 2).every((t) => t.pace && t.pace.syllablesPerSecond < 4.6),
  promptForFastSpeech: all.some((p) => p.kind === 'pace'),
  promptOnScreen: seen,
  facePrompt: !args.face || all.some((p) => p.kind === 'face'),
};
log('RESULT', ok);
process.exit(Object.values(ok).every(Boolean) ? 0 : 1);
