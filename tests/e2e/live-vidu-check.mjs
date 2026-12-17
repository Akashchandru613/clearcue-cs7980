// PAID: one real session with Maria on Vidu S2 and Gemini Live, as a student, then the real AI grading.
// It costs Vidu credit (about 30 cents a minute) and a few cents of Gemini, so it refuses to run without --paid.
// The "student" is the Mac's own voice (say) played into a simulated microphone; the session is ended after
// MAX_S seconds whatever happens, and the server and Chrome are killed on exit. The class and the recordings
// go to a temporary folder that is deleted afterwards. Report and screenshots: test-output/live-vidu-check.
//
//   node tests/e2e/live-vidu-check.mjs --paid
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

if (!process.argv.includes('--paid')) {
  console.error('This runs a real, paid Vidu + Gemini session. Run it with --paid if you mean it.');
  process.exit(2);
}
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-output', 'live-vidu-check');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const PORT = 8841;
const DEBUG = 9541;
const MAX_S = 240; // hard stop for the paid part, from the moment the session is live
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const lines = [];
const log = (...m) => { const l = `[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)} s] ${m.join(' ')}`; lines.push(l); console.log(l); };
const BASE = `http://127.0.0.1:${PORT}`;

// ---- the student's lines, spoken by the Mac ----
const SAY = {
  hello: 'Hi Maria, I am your clinician today. How are you feeling?',
  name1: 'Maria, what is this picture?',
  cue1: 'It starts with sh, like shoe.',
  name2: 'Good. What is this one?',
  cue2: 'You use it to open a door.',
  name3: 'And what is this one?',
  count1: 'Can you count from one to ten for me?',
  countCue: 'Let us count together. One, two, three, four.',
  count2: 'Let us try counting one more time, from one to ten.',
  praise: 'Good job, Maria. You are doing really well. Thank you for trying so hard.',
  pickup: 'Can you pick up the paper cup for me?',
};
const TTS = mkdtempSync(path.join(tmpdir(), 'vll-live-tts-'));
const wav = {};
for (const [k, text] of Object.entries(SAY)) {
  const aiff = path.join(TTS, `${k}.aiff`);
  const out = path.join(TTS, `${k}.wav`);
  execFileSync('say', ['-v', 'Samantha', '-r', '165', '-o', aiff, text]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@24000', aiff, out]);
  wav[k] = readFileSync(out).toString('base64');
}

// ---- server with the real .env, a throwaway class ----
const TMP = mkdtempSync(path.join(tmpdir(), 'vll-live-'));
const server = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), RECORDINGS_DIR: path.join(TMP, 'recordings'), CLASSROOM_DIR: path.join(TMP, 'class'), ACCESS_KEY: '', ADMIN_KEY: '', TEST_AVATAR: '', ENV_FILE: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const serverLog = [];
server.stdout.on('data', (d) => serverLog.push(String(d)));
server.stderr.on('data', (d) => serverLog.push(String(d)));
const chrome = spawn(
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-live-chrome-'))}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--window-size=1440,900', 'about:blank'],
  { stdio: 'ignore' },
);
let ev = null;
let ended = false;
const endSession = async () => {
  if (ended || !ev) return;
  ended = true;
  try { await ev(`(() => { const b = document.getElementById('stopBtn'); if (b && !b.disabled) b.click(); return true; })()`); } catch {}
};
const cleanup = () => {
  for (const p of [chrome, server]) try { p.kill('SIGKILL'); } catch {}
  for (const d of [TMP, TTS]) try { rmSync(d, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await endSession(); await sleep(1500); process.exit(1); });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`${BASE}/api/config`)).ok) break; } catch {}
  await sleep(150);
}
const config = await (await fetch(`${BASE}/api/config`)).json();
log('server up · Vidu configured:', String(Boolean(config.vidu?.configured ?? config.viduConfigured ?? true)), '· test avatar:', String(config.testAvatar));
if (config.testAvatar) throw new Error('TEST_AVATAR is set: this would not be a real Vidu session');

const api = async (method, url, body) => {
  const res = await fetch(BASE + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${JSON.stringify(data)}`);
  return data;
};
const { student } = await api('POST', '/api/class/students', { name: 'Live Check', email: 'live-check@example.edu' });
const { DEFAULT_PROFILES } = await import('../../public/js/profiles.js');
await api('POST', '/api/class/assignments', {
  title: 'Live check: naming with Maria',
  instructions: 'Greet Maria, run the naming task, ask her to count, praise her, ask her to pick up the cup.',
  setup: { profile: DEFAULT_PROFILES.maria, avatarMode: 'vidu', taskIds: ['naming'], taskId: 'naming', backend: 'gemini', coach: { pace: true, face: true } },
});
log('throwaway student and assignment created');

// ---- Chrome ----
let version;
for (let i = 0; i < 100 && !version; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${DEBUG}/json/version`)).json(); } catch { await sleep(150); }
}
const cdp = new WebSocket(version.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
await new Promise((r) => cdp.once('open', r));
let id = 0;
const pending = new Map();
const pageErrors = [];
const consoleErrors = [];
cdp.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.id && pending.has(m.id)) (pending.get(m.id)(m), pending.delete(m.id));
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description?.split('\n')[0]);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
});
const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pending.set(i, r); cdp.send(JSON.stringify({ id: i, method, params, sessionId })); });
const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
ev = async (expression, gesture = false, timeoutMs = 60000) => {
  const r = await Promise.race([send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: gesture }, sessionId), sleep(timeoutMs).then(() => ({ timeout: true }))]);
  if (r.timeout) throw new Error(`timed out: ${expression.slice(0, 60)}`);
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
await send('Runtime.enable', {}, sessionId);
await send('Page.enable', {}, sessionId);
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
    // simulated microphone: faint room noise + __say(); the camera stays Chrome's fake camera
    const ctx = new AudioContext({ sampleRate: 48000 });
    const dest = ctx.createMediaStreamDestination();
    const noise = ctx.createBufferSource(); const nb = ctx.createBuffer(1, 48000, 48000); const nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = (Math.random() * 2 - 1) * 0.0015;
    noise.buffer = nb; noise.loop = true; noise.connect(dest); noise.start();
    const realGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => { if (c && c.audio) { await ctx.resume(); return dest.stream.clone(); } return realGUM(c); };
    window.__say = async (b64) => { await ctx.resume(); const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); const buf = await ctx.decodeAudioData(bytes.buffer); const s = ctx.createBufferSource(); s.buffer = buf; s.connect(dest); s.start(); return buf.duration; };
  `,
}, sessionId);
let shot = 0;
const screenshot = async (name) => {
  try {
    const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, sessionId);
    writeFileSync(path.join(OUT, `${String(++shot).padStart(2, '0')}-${name}.jpg`), Buffer.from(r.result.data, 'base64'));
  } catch {}
};
const waitFor = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await ev(expr)) return true; } catch {}
    await sleep(250);
  }
  return false;
};

await send('Page.navigate', { url: `${BASE}/?s=${student.token}` }, sessionId);
await waitFor(`/Live check/.test(document.getElementById('panel-task').innerText)`, 20000);
log('student page open');

// ---- the paid part ----
const S = { turns: [], checks: {} };
let liveAt = 0;
let hardStop = null;
const patientClosed = () => ev(`window.voiceLab.evidence.toJSON().turns.filter((t) => t.role === 'patient' && t.endedAt != null).length`);
/** Say a line, then wait for Maria's reply to finish (or give up after waitS). */
const exchange = async (key, waitS = 25) => {
  if (ended) return null;
  const before = await patientClosed();
  const dur = await ev(`window.__say(${JSON.stringify(wav[key])})`);
  log(`student: "${SAY[key]}" (${dur.toFixed(1)} s)`);
  await sleep(dur * 1000);
  const end = Date.now() + waitS * 1000;
  let quietSince = 0;
  while (Date.now() < end && !ended) {
    const s = await ev(`({ closed: window.voiceLab.evidence.toJSON().turns.filter((t) => t.role === 'patient' && t.endedAt != null).length, speaking: Boolean(window.voiceLab.rt.patientSpeaking) })`);
    if (s.closed > before && !s.speaking) {
      if (!quietSince) quietSince = Date.now();
      if (Date.now() - quietSince > 2500) break;
    } else quietSince = 0;
    await sleep(250);
  }
  const turns = await ev(`window.voiceLab.evidence.toJSON().turns.filter((t) => t.role === 'patient').slice(${before}).map((t) => ({ text: (t.text || '').trim(), emotionCode: t.emotionCode ?? null, motionCode: t.motionCode ?? null }))`);
  for (const t of turns) log(`  Maria: "${t.text}" · emotion ${t.emotionCode} · motion ${t.motionCode}`);
  if (!turns.length) log('  (no reply)');
  S.turns.push({ key, said: SAY[key], replies: turns });
  return turns;
};
const chip = (label) => ev(`(() => { const b = [...document.querySelectorAll('#panel-task button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); b?.click(); return Boolean(b); })()`, true);
const said = (turns, re) => (turns ?? []).some((t) => re.test(t.text));

try {
  const started = await ev(`(async () => { document.getElementById('startBtn').click(); for (let i = 0; i < 450; i++) { await new Promise((r) => setTimeout(r, 200)); if (window.voiceLab.rt.active) return true; if (!window.voiceLab.rt.connecting && !document.getElementById('stageNotice').hidden && i > 20) return 'notice: ' + document.getElementById('stageNotice').innerText; } return false; })()`, true, 100000);
  log('session started:', String(started), '·', await ev(`document.getElementById('connBadge')?.textContent ?? ''`).catch(() => ''));
  if (started !== true) throw new Error(`the session did not start (${started})`);
  liveAt = Date.now();
  hardStop = setTimeout(() => { log('HARD STOP reached: ending the session'); endSession(); }, MAX_S * 1000);
  await sleep(4000);
  await screenshot('live-start');
  S.checks.viduVideo = await ev(`(() => { const v = [...document.querySelectorAll('video')].find((x) => x.videoWidth > 0 && !x.paused); return v ? v.videoWidth + 'x' + v.videoHeight : false; })()`);
  log('Vidu video playing:', String(S.checks.viduVideo));

  const hello = await exchange('hello');
  await chip('Begin task');
  await sleep(800);
  const n1 = await exchange('name1');
  await chip('Phonemic');
  const c1 = await exchange('cue1');
  await chip(said([...(n1 ?? []), ...(c1 ?? [])], /shirt/i) ? (said(n1, /shirt/i) ? 'Correct (independent)' : 'Correct after cue') : 'Error / paraphasia');
  await screenshot('naming-1');
  const n2 = await exchange('name2');
  await chip('Semantic');
  const c2 = await exchange('cue2');
  await chip(said([...(n2 ?? []), ...(c2 ?? [])], /\bkey\b/i) ? (said(n2, /\bkey\b/i) ? 'Correct (independent)' : 'Correct after cue') : 'Error / paraphasia');
  const n3 = await exchange('name3');
  await chip(said(n3, /\bcup\b/i) ? 'Correct (independent)' : 'Error / paraphasia');
  await chip('Complete task');
  const k1 = await exchange('count1', 35);
  const kc = await exchange('countCue', 30);
  const k2 = await exchange('count2', 35);
  await screenshot('counting');
  const pr = await exchange('praise');
  await sleep(1500);
  await screenshot('after-praise');
  const pu = await exchange('pickup', 30);
  await sleep(6000); // let the pickup clip play
  await screenshot('pickup');
  S.checks.secondsLive = Math.round((Date.now() - liveAt) / 1000);

  const all = S.turns.flatMap((x) => x.replies);
  const words = (t) => t.text.replace(/[^\p{L}\p{N}' ]/gu, ' ').split(/\s+/).filter(Boolean).length;
  const nonCount = S.turns.filter((x) => !x.key.startsWith('count')).flatMap((x) => x.replies);
  S.checks.replies = all.length;
  S.checks.maxWordsNonCounting = Math.max(0, ...nonCount.map(words));
  S.checks.meanWordsNonCounting = nonCount.length ? +(nonCount.reduce((a, t) => a + words(t), 0) / nonCount.length).toFixed(1) : 0;
  const praiseCodes = (pr ?? []).map((t) => t.emotionCode);
  const otherCodes = S.turns.filter((x) => x.key !== 'praise').flatMap((x) => x.replies.map((t) => t.emotionCode));
  S.checks.smileAfterPraise = praiseCodes.includes(2);
  S.checks.smileElsewhere = otherCodes.filter((c) => c === 2).length;
  S.checks.neutralCodes = all.filter((t) => t.emotionCode === 0).length;
  S.checks.emotionCodes = all.map((t) => t.emotionCode).join(',');
  S.checks.countingTurns = [k1, kc, k2].map((x) => (x ?? []).map((t) => t.text).join(' / '));
  const evts = await ev(`window.voiceLab.evidence.toJSON().events.filter((e) => /object_action|vidu|patient_state|error/i.test(e.type)).map((e) => e.type + (e.data ? ' ' + JSON.stringify(e.data).slice(0, 120) : ''))`);
  S.checks.objectActions = evts.filter((e) => e.startsWith('object_action'));
  S.events = evts.slice(-40);
  S.checks.hello = hello?.map((t) => t.text).join(' / ');
  S.checks.pickupReply = pu?.map((t) => t.text).join(' / ');
} catch (err) {
  log('ERROR:', err.message);
  S.error = err.message;
} finally {
  clearTimeout(hardStop);
  await endSession();
  log('session ended', liveAt ? `after ${Math.round((Date.now() - liveAt) / 1000)} s live` : '(never went live)');
}

// ---- submission and the real AI grading ----
let sub = null;
const submitted = await waitFor(`document.getElementById('submitTitle')?.textContent === 'Session submitted'`, 90000);
log('submitted:', String(submitted));
await screenshot('submitted');
if (submitted) {
  for (let i = 0; i < 120; i++) {
    const { submissions } = await api('GET', '/api/class/submissions');
    if (['done', 'failed'].includes(submissions[0]?.ai?.status)) {
      sub = (await api('GET', `/api/class/submissions/${submissions[0].id}`)).submission;
      break;
    }
    await sleep(1000);
  }
}
S.grading = sub ? {
  status: sub.ai?.status,
  error: sub.ai?.error ?? null,
  suggestedScore: sub.ai?.suggestedScore ?? null,
  model: sub.ai?.model ?? null,
  usage: sub.ai?.usage ?? null,
  analysis: sub.ai?.analysis ?? null,
  turns: sub.evidence?.turns?.length ?? 0,
  items: (sub.evidence?.taskEvidence ?? []).map((r) => `${r.target}: ${r.outcome} (${r.cues?.length ?? 0} cues) · "${r.patientResponse ?? ''}"`),
  recordingParts: sub.recording?.parts?.length ?? 0,
} : null;
log('grading:', JSON.stringify(S.grading?.status), 'score', String(S.grading?.suggestedScore));
S.pageErrors = pageErrors;
S.consoleErrors = consoleErrors.slice(-15);
S.serverTail = serverLog.join('').split('\n').filter((l) => /vidu|error|fail|live|analysis/i.test(l)).slice(-30);
writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(S, null, 2));
writeFileSync(path.join(OUT, 'log.txt'), lines.join('\n'));
log('report in test-output/live-vidu-check');
process.exit(S.error ? 1 : 0);
