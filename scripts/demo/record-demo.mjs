// Records an automated demo video of the lab for the team: Maria (Vidu S2 + Gemini 3.8 Live), both shared VOICE
// tasks with the Hint cues, an object pick-up, and the automatic session recording (REC badge, saved video
// reopened in Evidence). The student's lines are spoken by a macOS voice through a simulated microphone, and
// the student camera is a drawn, labelled stand-in. The tab records itself with both voices (page-inject.js).
//
//   node scripts/demo/record-demo.mjs --out=../docs/demo.mp4      the full demo (a live Vidu session: ~1 credit/s)
//   node scripts/demo/record-demo.mjs --dry --out=/tmp/dry.mp4    no session: checks capture, layout and sound path
//
// Runs its own server (port 8813) and headless Chrome; the lab server on 8787 is not touched.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const DRY = Boolean(args.dry);
const OUT = path.resolve(String(args.out ?? path.join(ROOT, 'test-output', 'demo', 'demo.mp4')));
mkdirSync(path.dirname(OUT), { recursive: true });
const PORT = 8813;
const RECEIVER = 8814;
const DEBUG = 9490;
const W = Number(args.width ?? 1440);
const H = Number(args.height ?? 900);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const say_ = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s]`, ...m);

// ---- the student's lines (macOS TTS) ------------------------------------------------------------------------------
const LINES = {
  greet: 'Hi Maria, nice to see you. How are you feeling today?',
  shirtQ: 'What is this item of clothing called?',
  shirt1: 'It is what you wear on your upper body.',
  shirt2: 'It starts with sh, like shoe.',
  shirt3: 'Say shirt.',
  shirtYes: 'Yes, shirt. Thank you for working on that.',
  rain: 'When it rains, you use an...',
  rain1: 'It keeps you dry in the rain. You hold it above your head.',
  rain2: 'It starts with um.',
  rain3: 'Say umbrella.',
  rainYes: 'Yes, umbrella. Well done.',
  cup: 'Maria, could you pick up the cup for me, please?',
  bye: 'Thank you, Maria. You did really well today. Let us stop here.',
};
const SPEECH = path.join(tmpdir(), 'vll-demo-speech');
mkdirSync(SPEECH, { recursive: true });
const wav = {};
for (const [k, text] of Object.entries(LINES)) {
  const f = path.join(SPEECH, `${k}.wav`);
  if (!existsSync(f)) {
    execFileSync('say', ['-v', 'Samantha', '-r', '170', '-o', path.join(SPEECH, `${k}.aiff`), text]);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@24000', '-c', '1', path.join(SPEECH, `${k}.aiff`), f]);
  }
  wav[k] = readFileSync(f).toString('base64');
}

// ---- Vidu credits (before and after) --------------------------------------------------------------------------------
const env = Object.fromEntries(readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n').map((l) => /^([A-Z_]+)=(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
async function credits() {
  try {
    const r = await fetch(`https://${env.VIDU_HOST || 'api.vidu.com'}/ent/v2/credits`, { headers: { Authorization: `Token ${env.VIDU_API_KEY}` } });
    const j = await r.json();
    return j.remains?.reduce?.((s, x) => s + (x.credit_remain ?? 0), 0) ?? j.credit_remain ?? JSON.stringify(j).slice(0, 120);
  } catch (err) {
    return `unknown (${err.message})`;
  }
}

// ---- receiver for the tab recording -------------------------------------------------------------------------------
writeFileSync(OUT, Buffer.alloc(0));
let nextSeq = 0;
const receiver = http.createServer(async (req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Private-Network': 'true' };
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  const seq = Number(new URL(req.url, 'http://x').searchParams.get('seq'));
  const parts = [];
  for await (const c of req) parts.push(c);
  if (seq !== nextSeq) return res.writeHead(409, cors).end();
  appendFileSync(OUT, Buffer.concat(parts));
  nextSeq++;
  res.writeHead(200, cors).end('ok');
});
await new Promise((r) => receiver.listen(RECEIVER, '127.0.0.1', r));

// ---- server and browser --------------------------------------------------------------------------------------------
const serverLog = [];
const pageErrors = [];
let frameCount = 0;
const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', (d) => serverLog.push(...String(d).split('\n').filter(Boolean)));
server.stderr.on('data', (d) => serverLog.push(...String(d).split('\n').filter(Boolean)));
const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new',
  `--remote-debugging-port=${DEBUG}`,
  `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-demo-'))}`,
  '--no-first-run',
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio',
  '--auto-accept-this-tab-capture',
  '--use-fake-ui-for-media-stream',
  '--ignore-gpu-blocklist',
  `--window-size=${W},${H}`,
  'about:blank',
], { stdio: 'ignore' });
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  try { chrome.kill('SIGKILL'); } catch {}
  try { server.kill('SIGKILL'); } catch {}
  try { receiver.close(); } catch {}
};
process.on('exit', cleanup);
const fail = (err) => {
  console.error('FAILED:', err?.message ?? err);
  console.error('page errors:', pageErrors.slice(0, 10));
  console.error('server log:', serverLog.slice(-12));
  process.exit(1);
};
process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);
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
let msgId = 0;
const pending = new Map();
cdp.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
  if (m.method === 'Page.screencastFrame') {
    cdp.send(JSON.stringify({ id: ++msgId, method: 'Page.screencastFrameAck', params: { sessionId: m.params.sessionId }, sessionId: m.sessionId }));
    frameCount++;
    cdp.send(JSON.stringify({ id: ++msgId, method: 'Runtime.evaluate', params: { expression: `window.__frame && window.__frame(${JSON.stringify(m.params.data)}, ${m.params.metadata?.timestamp ?? 0})` }, sessionId: m.sessionId }));
  }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 200));
});
const send = (method, params = {}, sessionId) =>
  new Promise((r) => {
    const i = ++msgId;
    pending.set(i, r);
    cdp.send(JSON.stringify({ id: i, method, params, sessionId }));
  });

const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
const ev = async (expr, { timeoutMs = 120000, gesture = false } = {}) => {
  const r = await Promise.race([send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: gesture }, sessionId), sleep(timeoutMs).then(() => ({ timeout: true }))]);
  if (r.timeout) throw new Error(`timed out: ${expr.slice(0, 80)}`);
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text).slice(0, 400));
  return r.result?.result?.value;
};
await send('Runtime.enable', {}, sessionId);
await send('Page.enable', {}, sessionId);
await send('DOM.enable', {}, sessionId);

const settings = {
  session: { backend: 'vertex', model: 'gemini-3.8-live', avatarMode: 'vidu', vadMode: 'auto', speakerSafe: true, bargeIn: true, record: true, stageShape: 'wide' },
  profileId: 'maria',
  tab: 'session',
};
const inject = readFileSync(path.join(ROOT, 'scripts/demo/page-inject.js'), 'utf8').replaceAll('__SETTINGS__', JSON.stringify(settings));
await send('Page.addScriptToEvaluateOnNewDocument', { source: inject }, sessionId);
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` }, sessionId);
for (let i = 0; i < 200; i++) {
  await sleep(150);
  try { if (await ev('Boolean(window.voiceLab && window.voiceLab.rt.config)', { timeoutMs: 2000 })) break; } catch {}
}
say_('app loaded');

const tab = (name) => ev(`document.querySelector('[data-tab=${name}]').click()`);
const click = (text, scope = 'body', { prefix = false } = {}) =>
  ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find((x) => ${prefix ? `x.textContent.trim().startsWith(${JSON.stringify(text)})` : `x.textContent.trim() === ${JSON.stringify(text)}`}); if (!b || b.disabled) return false; b.click(); return true; })()`);
const caption = (step, text) => ev(`window.__caption(${JSON.stringify(step)}, ${JSON.stringify(text)})`);
const card = (html) => ev(`window.__card(${JSON.stringify(html)})`);
const patientTurns = () => ev(`window.voiceLab.evidence.toJSON().turns.filter((t) => t.role === 'patient').map((t) => (t.text ?? '').trim())`);

// ---- the patient's picture at the table (the app finds the objects on it with Gemini vision) -------------------------
await tab('avatar');
await sleep(800);
const { result: { result: inputRef } } = await send('Runtime.evaluate', { expression: `document.querySelector('#panel-avatar input[type=file][accept*="webp"]')` }, sessionId);
if (!inputRef?.objectId) throw new Error('the Vidu picture input is not on the Avatar tab');
await send('DOM.setFileInputFiles', { files: [path.join(ROOT, 'public/test-assets/maria-vidu-table.jpg')], objectId: inputRef.objectId }, sessionId);
for (let i = 0; i < 120; i++) {
  await sleep(500);
  if (await ev(`Boolean(window.voiceLab.rt.viduScenes?.maria?.objects?.length)`)) break;
}
say_('table objects:', await ev(`(window.voiceLab.rt.viduScenes?.maria?.objects ?? []).map((o) => o.name).join(', ')`));
await tab('session');
await ev(`[...document.querySelectorAll('#panel-session h3')].find((x) => /recording/i.test(x.textContent))?.scrollIntoView({ block: 'start' })`);

// ---- the tab recording ----------------------------------------------------------------------------------------------------
const cap = await ev(`window.__startCapture({ receiver: 'http://127.0.0.1:${RECEIVER}', width: ${W}, height: ${H}, audioDelay: ${Number(args.audioDelay ?? 0.03)}, types: ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.4d0028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus'] })`, { gesture: true });
await send('Page.startScreencast', { format: 'jpeg', quality: 85, maxWidth: W, maxHeight: H, everyNthFrame: 1 }, sessionId);
say_('capturing the tab:', cap);
await card(`<h1>VOICE Live Lab</h1><p>Maria, a virtual patient with severe non-fluent aphasia</p><p>Gemini 3.8 Live (voice and behaviour) · Vidu S2 (photoreal video from one picture)</p><p class="fine">Automated demo: the student’s lines are spoken by a computer voice, and the student camera is a labelled stand-in.</p>`);
await sleep(6000);
await card(null);
await sleep(800);

async function finish(note) {
  if (note) say_(note);
  await caption('', '');
  await card(`<h1>VOICE Live Lab</h1><p>Shared tasks with one-at-a-time Hint cues · objects on the table</p><p>Automatic session recording: the student’s camera and both voices, saved when the session ends</p>`);
  await sleep(4000);
  await send('Page.stopScreencast', {}, sessionId);
  await sleep(500);
  const stats = await ev('window.__stopCapture()', { timeoutMs: 60000 });
  stats.screencastFrames = frameCount;
  // Chrome writes the MP4 header again once the first real frame arrives; players (QuickTime, Safari) cannot
  // open a file with two, so keep only the last header before the first fragment
  const buf = readFileSync(OUT);
  let off = 0;
  let keep = 0;
  while (off + 8 <= buf.length) {
    const size = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    if (type === 'moof' || size < 8) break;
    if (type === 'ftyp') keep = off;
    off += size;
  }
  if (keep > 0) {
    writeFileSync(OUT, buf.subarray(keep));
    stats.removedDuplicateHeaderBytes = keep;
  }
  say_('tab recording stopped:', stats, '→', OUT);
  const log = await ev('window.__demoLog');
  say_('page log:', log);
  if (pageErrors.length) say_('page errors:', pageErrors.slice(0, 8));
  const vidu = serverLog.filter((l) => /vidu|credit|recording|error/i.test(l)).slice(-15);
  say_('server log (last lines):', vidu);
  cleanup();
  process.exit(0);
}

if (DRY) {
  await caption('Dry run', 'Checking the tab recording, the captions and the layout. No session is started.');
  await ev(`window.__say(${JSON.stringify(wav.greet)})`);
  await sleep(5000);
  await tab('task');
  await sleep(1500);
  await tab('evidence');
  await sleep(1500);
  await finish('dry run done');
}

// ---- the session ------------------------------------------------------------------------------------------------------------
// keep the paid session to about 6 minutes, whatever Maria does
let liveAt = Date.now();
const liveSeconds = () => (Date.now() - liveAt) / 1000;
const before = await credits();
say_('Vidu credits before:', before);

/** Speak a line, then wait for Maria's answer: her reply turn closes, then her voice stays quiet for a moment. */
async function line(key, { quietMs = 2200, maxMs = 50000 } = {}) {
  const n = (await patientTurns()).length;
  const dur = await ev(`window.__say(${JSON.stringify(wav[key])})`);
  say_(`student: ${LINES[key]}`);
  await sleep(dur * 1000 + 400);
  const out = await ev(`(async () => {
    const t0 = performance.now();
    const turns = () => window.voiceLab.evidence.toJSON().turns.filter((t) => t.role === 'patient' && t.endedAt != null).length;
    while (turns() <= ${n} && performance.now() - t0 < ${maxMs}) await new Promise((r) => setTimeout(r, 200));
    let quiet = performance.now();
    while (performance.now() - t0 < ${maxMs}) {
      if (window.__patientLevel() > window.__quietLevel) quiet = performance.now();
      else if (performance.now() - quiet > ${quietMs}) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return { turns: turns(), waited: Math.round(performance.now() - t0) };
  })()`, { timeoutMs: maxMs + 20000 });
  const last = (await patientTurns()).at(-1) ?? '';
  say_(`maria: ${last}   (${out.waited} ms)`);
  await sleep(700);
  return last;
}

await caption('Session tab', 'Session recording is on by default: the student’s camera (face and upper body) and both voices.');
await sleep(3500);
await caption('Start', 'Start session: the page asks for the camera and microphone, connects Maria, and starts recording on its own.');
let started = await ev(`(async () => { document.getElementById('startBtn').click(); for (let i = 0; i < 200; i++) { await new Promise((r) => setTimeout(r, 200)); if (window.voiceLab.rt.active) return true; if (!document.getElementById('stageNotice').hidden && !window.voiceLab.rt.connecting) return false; } return window.voiceLab.rt.active; })()`, { gesture: true, timeoutMs: 60000 });
if (!started) {
  say_('start failed:', await ev(`document.getElementById('stageNotice').innerText`), '→ trying once more in 20 s');
  await sleep(20000);
  started = await ev(`(async () => { document.getElementById('startBtn').click(); for (let i = 0; i < 200; i++) { await new Promise((r) => setTimeout(r, 200)); if (window.voiceLab.rt.active) return true; } return window.voiceLab.rt.active; })()`, { gesture: true, timeoutMs: 60000 });
  if (!started) await finish(`could not start: ${await ev(`document.getElementById('stageNotice').innerText`)}`);
}
// wait for Maria's video
for (let i = 0; i < 120; i++) {
  if (await ev(`Boolean(window.voiceLab.rt.heygen?.video)`)) break;
  await sleep(500);
}
await sleep(2500);
// her stream's level at rest, so "quiet" means quiet for this stream
await ev(`(async () => { let m = 0; for (let i = 0; i < 15; i++) { m = Math.max(m, window.__patientLevel()); await new Promise((r) => setTimeout(r, 100)); } window.__quietLevel = Math.max(0.004, m * 2.5); return window.__quietLevel; })()`);
liveAt = Date.now();
say_('session live; REC badge:', await ev(`!document.getElementById('recBadge').hidden`), 'quiet level', await ev('window.__quietLevel'));
await tab('task');
await caption('Recording', 'The red REC badge shows the session is being recorded; the student sees what the camera records (bottom right of the stage).');
await sleep(3500);

await caption('Greeting', 'The student greets Maria. Her answers are short and effortful: she is tired, and gropes for words.');
await line('greet');
if ((await ev('window.__patientMax()')) < 0.01) await finish('Maria’s voice is not reaching the page soundtrack: stopping early to save credits');

// Task A: object naming (shared script), Hint reveals one cue per click
await ev(`(() => { const s = document.querySelector('#panel-task select'); s.value = 'naming'; s.dispatchEvent(new Event('change')); })()`);
await sleep(600);
await click('Begin task', '#panel-task');
await caption('Task A · Object naming', 'The shared VOICE script: the picture card is shown to Maria. Target word: shirt.');
await sleep(2500);
let said = await line('shirtQ');
const cueLines = { shirt: ['shirt1', 'shirt2', 'shirt3'], umbrella: ['rain1', 'rain2', 'rain3'] };
async function cueUntil(target, label) {
  for (let i = 0; i < 3 && !new RegExp(target, 'i').test(said) && liveSeconds() < 300; i++) {
    await click('Hint', '#panel-task', { prefix: true });
    await caption(label, `Hint ${i + 1} of 3 (${['meaning', 'first sound', 'model'][i]}): each click reveals one cue, in the order meaning → first sound → model.`);
    await sleep(1800);
    said = await line(cueLines[target][i]);
  }
  return new RegExp(target, 'i').test(said);
}
const gotShirt = await cueUntil('shirt', 'Task A · Object naming');
const shirtHints = await ev(`window.voiceLab.rt.task.hints ?? 0`);
await click(gotShirt ? (shirtHints ? 'Correct after cue' : 'Correct (independent)') : 'Error / paraphasia', '#panel-task');
await caption('Task A · Object naming', gotShirt ? (shirtHints ? 'Maria names the shirt after the cues; the outcome is logged as “Correct after cue”.' : 'Maria finds “shirt” with effort and no cue; the outcome is logged as “Correct (independent)”.') : 'The outcome is logged.');
if (gotShirt) await line('shirtYes', { maxMs: 25000 });
await click('Complete task', '#panel-task');
await sleep(800);

// Task C: sentence completion (shared script)
await ev(`(() => { const s = document.querySelector('#panel-task select'); s.value = 'completion'; s.dispatchEvent(new Event('change')); })()`);
await sleep(600);
await click('Begin task', '#panel-task');
await caption('Task C · Sentence completion', 'The shared VOICE sentence, spoken only: “When it rains, you use an…”. Target word: umbrella.');
await sleep(2000);
said = await line('rain');
const gotUmbrella = await cueUntil('umbrella', 'Task C · Sentence completion');
await click(gotUmbrella ? (/umbrella/i.test(said) && !(await ev(`(window.voiceLab.rt.task.hints ?? 0) > 0`)) ? 'Correct (independent)' : 'Correct after cue') : 'Error / paraphasia', '#panel-task');
if (gotUmbrella) await line('rainYes', { maxMs: 25000 });
await click('Complete task', '#panel-task');
await sleep(800);

// an object on the table
if (liveSeconds() < 330) {
await caption('Objects on the table', 'Maria can pick up what is on the table in her picture: slowly, with a trembling hand, then sets it back in its place.');
await line('cup', { quietMs: 3000 });
await sleep(11000); // the reach, hold and setting down
}

await caption('Closing', 'The student closes the session.');
await line('bye', { maxMs: 30000 });

// end: the recording stops and is saved
await caption('End session', 'End session: the recording stops and is saved automatically.');
await ev(`document.getElementById('stopBtn').click()`, { gesture: true });
for (let i = 0; i < 60; i++) {
  if (await ev(`document.getElementById('transcript').innerText.includes('Recording saved')`)) break;
  await sleep(500);
}
const after = await credits();
say_('saved:', await ev(`[...document.querySelectorAll('#transcript p, #transcript div')].map((x) => x.innerText).filter((t) => /Recording saved/.test(t)).at(-1) ?? ''`));
await sleep(2500);

await tab('evidence');
await caption('Evidence → Recordings', 'Every session’s video is listed here; it can be played in the page or downloaded.');
await sleep(3000);
await click('Play', '#panel-evidence');
await sleep(800);
await ev(`(async () => { const v = document.querySelector('#panel-evidence video'); window.__mixElement(v); v.currentTime = 0; await v.play(); return v.duration; })()`, { gesture: true });
await caption('The saved session video', 'The student’s camera with both voices, even with headphones: the student’s microphone and Maria’s voice are mixed in the page.');
await sleep(15000);
await ev(`document.querySelector('#panel-evidence video')?.pause()`);
say_('Vidu credits after:', after, '(before:', before + ')');
await finish('demo done');
