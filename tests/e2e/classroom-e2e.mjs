// The class, end to end in the real app, offline (the mock Live server, the AI analysis mocked, Chrome's fake
// camera and microphone, a temporary class and recordings folder): the instructor adds a student and an assignment;
// the student opens their personal link, sees only the briefing and the practice controls, does a session and
// submits it; the AI's analysis of the detailed session record arrives for the instructor (no video goes to the AI);
// the student sees "Awaiting review"
// until the instructor releases a grade, then only the score and the feedback. Screenshots in test-output/classroom-e2e.
//
//   node tests/e2e/classroom-e2e.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-output', 'classroom-e2e');
mkdirSync(OUT, { recursive: true });
const PORT = 8826;
const MOCK = 8827;
const DEBUG = 9503;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)} s]`, ...m);
const BASE = `http://127.0.0.1:${PORT}`;

const TMP = mkdtempSync(path.join(tmpdir(), 'vll-class-'));
const CLASS = path.join(TMP, 'class');
const REC = path.join(TMP, 'recordings');
const mock = spawn(process.execPath, ['tests/mock-live-server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(MOCK) }, stdio: 'ignore' });
const server = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), GEMINI_API_KEY: 'mock', GEMINI_LIVE_WS_URL: `ws://127.0.0.1:${MOCK}/`, RECORDINGS_DIR: REC, CLASSROOM_DIR: CLASS, ANALYSIS_MOCK: '1', ACCESS_KEY: '', ADMIN_KEY: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const serverLog = [];
server.stdout.on('data', (d) => serverLog.push(String(d)));
server.stderr.on('data', (d) => serverLog.push(String(d)));
const chrome = spawn(
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-class-chrome-'))}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--window-size=1440,900', 'about:blank'],
  { stdio: 'ignore' },
);
const cleanup = () => {
  for (const p of [chrome, server, mock]) try { p.kill('SIGKILL'); } catch {}
  try { rmSync(TMP, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`${BASE}/api/config`)).ok) break; } catch {}
  await sleep(150);
}

// the instructor (this computer, no keys: the instructor) sets up the class through the API
const api = async (method, url, body, headers = {}) => {
  const res = await fetch(BASE + url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${JSON.stringify(data)}`);
  return data;
};
const { student } = await api('POST', '/api/class/students', { name: 'Ana Lopez', email: 'ana@example.edu' });
const { DEFAULT_PROFILES } = await import('../../public/js/profiles.js');
const { assignment } = await api('POST', '/api/class/assignments', {
  title: 'Week 3: object naming',
  instructions: 'Run the object-naming task with Maria. Cue before you give her a word.',
  setup: { profile: DEFAULT_PROFILES.maria, avatarMode: 'local', taskId: 'naming', backend: 'gemini', coach: { pace: true, face: true } },
});
log('student and assignment created');

// ---- Chrome over CDP ----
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
let shot = 0;
const screenshot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(path.join(OUT, `${String(++shot).padStart(2, '0')}-${name}.png`), Buffer.from(r.result.data, 'base64'));
};
const waitFor = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await ev(expr)) return true; } catch {}
    await sleep(200);
  }
  return false;
};
const visible = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return Boolean(e && e.offsetParent !== null && getComputedStyle(e).display !== 'none'); })()`;

// ---- the student ----
await send('Page.navigate', { url: `${BASE}/?s=${student.token}` }, sessionId);
const briefed = await waitFor(`/Week 3: object naming/i.test(document.getElementById('panel-task').innerText) && document.getElementById('studentName').textContent === 'Ana Lopez'`);
const studentView = {
  briefing: briefed,
  name: await ev(`document.getElementById('studentName').textContent`),
  patientTabHidden: !(await ev(visible('[data-tab=patient]'))),
  avatarTabHidden: !(await ev(visible('[data-tab=avatar]'))),
  sessionTabHidden: !(await ev(visible('[data-tab=session]'))),
  evidenceTabHidden: !(await ev(visible('[data-tab=evidence]'))),
  typingHidden: !(await ev(visible('#textForm'))),
  codesHidden: !(await ev(visible('#stageCodes'))),
  topbarHidden: !(await ev(visible('.topbar'))),
  noTaskPicker: await ev(`!document.querySelector('#panel-task select')`),
  consentShown: await ev(`/Gemini AI reads a written record/.test(document.getElementById('panel-task').innerText)`),
  patientIsMaria: await ev(`window.voiceLab.state.profileId === 'maria'`),
};
log('student view:', JSON.stringify(studentView));
await screenshot('student-briefing');

// a session: start, one exchange, a task item with a cue and an outcome, end
const started = await ev(`(async () => { document.getElementById('startBtn').click(); for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 200)); if (window.voiceLab.rt.active) return true; } return false; })()`, true);
log('session active:', started);
await waitFor(`!document.getElementById('recBadge').hidden`, 10000);
await ev(`document.querySelector('#panel-task button')?.click()`, true); // Begin task
await sleep(500);
await ev(`(() => {
  const h = window.voiceLab.handleMessage;
  h({ serverContent: { inputTranscription: { text: 'Hi Maria. What is this?' } } });
  h({ serverContent: { outputTranscription: { text: 'sh... sh... shirt' } } });
  h({ serverContent: { turnComplete: true } });
})()`);
await sleep(400);
const clickChip = (label) => ev(`(() => { const b = [...document.querySelectorAll('#panel-task .chip')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); b?.click(); return Boolean(b); })()`, true);
const cued = await clickChip('Phonemic');
const outcome = await clickChip('Correct after cue');
log('cue and outcome logged:', cued, outcome);
await sleep(4000); // a few seconds of recording
await screenshot('student-session');
await ev(`document.getElementById('stopBtn').click()`, true);
const submitted = await waitFor(`document.getElementById('submitTitle').textContent === 'Session submitted'`, 30000);
log('submitted:', submitted, '·', await ev(`document.getElementById('submitText').textContent`));
await screenshot('student-submitted');

// the instructor's side: the submission, its recording and the AI copy, and the mock analysis
let sub = null;
for (let i = 0; i < 60; i++) {
  const { submissions } = await api('GET', '/api/class/submissions');
  if (submissions[0]?.ai.status === 'done' || submissions[0]?.ai.status === 'failed') {
    sub = (await api('GET', `/api/class/submissions/${submissions[0].id}`)).submission;
    break;
  }
  await sleep(500);
}
const instructorSide = {
  found: Boolean(sub),
  student: sub?.studentName,
  turns: sub?.evidence?.turns?.length ?? 0,
  items: sub?.evidence?.taskEvidence?.length ?? 0,
  recordingParts: sub?.recording?.parts?.length ?? 0,
  videoCopy: sub?.video?.status,
  videoBytes: sub?.video?.bytes ?? 0,
  aiStatus: sub?.ai?.status,
  aiUsedVideo: sub?.ai?.usedVideo,
  suggested: sub?.ai?.suggestedScore,
  videoFileOnDisk: readdirSync(path.join(CLASS, 'submissions')).some((f) => f.includes('.video.')),
  recordHasTurns: /Student: "Hi Maria\. What is this\?"/.test(sub?.ai?.input ?? '') && /Maria[^:]*: "sh\.\.\. sh\.\.\. shirt"/.test(sub?.ai?.input ?? ''),
  recordHasTask: /The student logged a phonemic cue/.test(sub?.ai?.input ?? '') && /recorded shirt: correct after a cue/.test(sub?.ai?.input ?? ''),
};
log('instructor side:', JSON.stringify(instructorSide));

// the student's grades: awaiting review, nothing else
await ev(`document.querySelector('[data-view=grades]').click()`, true);
await waitFor(`/Awaiting review/.test(document.getElementById('gradesView').innerText)`);
const awaiting = await ev(`document.getElementById('gradesView').innerText`);
await screenshot('student-grades-awaiting');

// the instructor's review page in the browser
await send('Page.navigate', { url: `${BASE}/instructor.html#review/${sub?.id}` }, sessionId);
const reviewShown = await waitFor(`/AI's analysis/.test(document.body.innerText) && /suggested/.test(document.body.innerText)`);
const reviewPage = {
  shown: reviewShown,
  video: await ev(`Boolean(document.querySelector('.review-video'))`),
  criteria: await ev(`document.querySelectorAll('.criterion').length`),
  whatTheAiRead: await ev(`/Timeline \\(session time\\)/.test(document.querySelector('.ai-input pre')?.textContent ?? '')`),
  prefilled: await ev(`document.querySelector('.grade-text')?.value ?? ''`),
  score: await ev(`document.querySelector('.grade-score-input')?.value ?? ''`),
};
log('review page:', JSON.stringify(reviewPage));
await screenshot('instructor-review');
// release through the page's own form (the confirm dialog accepted)
await ev(`window.confirm = () => true`);
await ev(`(() => { document.querySelector('.grade-text').value = 'You gave Maria time and cued her well. Next time, give the phonemic cue a moment earlier.'; document.querySelector('.grade-score-input').value = '8.5'; [...document.querySelectorAll('.review-grade button')].find((b) => /Release/.test(b.textContent)).click(); })()`, true);
const releasedNote = await waitFor(`/Released to Ana Lopez/.test(document.body.innerText)`);
await screenshot('instructor-released');
await send('Page.navigate', { url: `${BASE}/instructor.html#submissions` }, sessionId);
await waitFor(`/Released · 8.5/.test(document.body.innerText)`);
await screenshot('instructor-submissions');
await send('Page.navigate', { url: `${BASE}/instructor.html#students` }, sessionId);
await waitFor(`/Ana Lopez/.test(document.body.innerText)`);
await screenshot('instructor-students');
await send('Page.navigate', { url: `${BASE}/instructor.html#assignments` }, sessionId);
await waitFor(`/Week 3: object naming/.test(document.body.innerText)`);
await screenshot('instructor-assignments');

// the student again: the score and the feedback
await send('Page.navigate', { url: `${BASE}/?s=${student.token}` }, sessionId);
await waitFor(`document.getElementById('studentName').textContent === 'Ana Lopez'`);
await ev(`document.querySelector('[data-view=grades]').click()`, true);
const graded = await waitFor(`/8\\.5/.test(document.getElementById('gradesView').innerText) && /cued her well/.test(document.getElementById('gradesView').innerText)`);
const gradesText = await ev(`document.getElementById('gradesView').innerText`);
await screenshot('student-grades-released');

// a bad link
await send('Page.navigate', { url: `${BASE}/?s=${'x'.repeat(24)}` }, sessionId);
const badLink = await waitFor(`/not valid any more/.test(document.getElementById('panel-task').innerText) && document.getElementById('startBtn').disabled`);

// ---- a hosted copy (ACCESS_KEY and ADMIN_KEY set): the staff key runs the class; a student's link opens the lab
// and their own pages, never the class pages, and lists only its own recordings ----
const HPORT = 8828;
const HTMP = mkdtempSync(path.join(tmpdir(), 'vll-class-hosted-'));
const hosted = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(HPORT), GEMINI_API_KEY: 'mock', GEMINI_LIVE_WS_URL: `ws://127.0.0.1:${MOCK}/`, RECORDINGS_DIR: path.join(HTMP, 'rec'), CLASSROOM_DIR: path.join(HTMP, 'class'), ANALYSIS_MOCK: '1', ACCESS_KEY: 'shared-key-123', ADMIN_KEY: 'staff-key-456' },
  stdio: 'ignore',
});
process.on('exit', () => { try { hosted.kill('SIGKILL'); rmSync(HTMP, { recursive: true, force: true }); } catch {} });
const H = `http://127.0.0.1:${HPORT}`;
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`${H}/`)).ok) break; } catch {}
  await sleep(150);
}
const status = async (url, headers = {}, init = {}) => (await fetch(H + url, { headers, ...init })).status;
const staff = { 'x-access-key': 'shared-key-123', 'x-admin-key': 'staff-key-456' };
const hostedStudent = (await (await fetch(`${H}/api/class/students`, { method: 'POST', headers: { ...staff, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Ben Ortiz' }) })).json()).student;
const sh = { 'x-student-token': hostedStudent.token };
const wsOpens = (q) => new Promise((resolve) => {
  const w = new WebSocket(`ws://127.0.0.1:${HPORT}/live?backend=gemini${q}`, { headers: { Origin: H } });
  w.on('open', () => (w.close(), resolve(true)));
  w.on('error', () => resolve(false));
  w.on('unexpected-response', () => resolve(false));
});
const hostedChecks = {
  noKeyNoClass: (await status('/api/class/students')) === 401,
  accessKeyIsNotStaff: (await status('/api/class/students', { 'x-access-key': 'shared-key-123' })) === 403,
  staffKeyRunsClass: (await status('/api/class/students', staff)) === 200,
  studentOpensLab: (await status('/api/config', sh)) === 200,
  studentOwnPage: (await status('/api/me', sh)) === 200,
  studentNotStaff: (await status('/api/class/students', { ...sh, 'x-admin-key': 'staff-key-456' })) === 403,
  badLinkRefused: (await status('/api/config', { 'x-student-token': 'y'.repeat(24) })) === 401,
  studentLiveRelay: await wsOpens(`&s=${hostedStudent.token}`),
  noLinkNoLiveRelay: !(await wsOpens('')),
};
log('hosted copy:', JSON.stringify(hostedChecks));

if (pageErrors.length) log('page errors:', pageErrors.slice(0, 5));
const ok = {
  hostedCopy: Object.values(hostedChecks).every(Boolean),
  studentSeesOnlyPractice: Object.values(studentView).every(Boolean),
  sessionStarted: started,
  submitted,
  submissionWithRecording: instructorSide.found && instructorSide.recordingParts >= 1,
  noVideoToTheAi: instructorSide.videoCopy === 'none' && !instructorSide.videoFileOnDisk && instructorSide.aiUsedVideo === false,
  evidenceArrived: instructorSide.turns >= 2 && instructorSide.items === 1,
  aiAnalysedTheRecord: instructorSide.aiStatus === 'done' && instructorSide.suggested != null && instructorSide.recordHasTurns && instructorSide.recordHasTask,
  awaitingOnly: /Awaiting review/.test(awaiting) && !/Mock/.test(awaiting) && !/\/ 10/.test(awaiting),
  reviewPage: reviewPage.shown && reviewPage.video && reviewPage.criteria === 6 && reviewPage.whatTheAiRead && /Mock feedback/.test(reviewPage.prefilled) && reviewPage.score !== '',
  released: releasedNote,
  studentSeesGrade: graded && !/Mock/.test(gradesText),
  badLinkRefused: badLink,
  noPageErrors: pageErrors.length === 0,
};
log('RESULT', ok);
if (!Object.values(ok).every(Boolean)) console.log(serverLog.join('').split('\n').filter((l) => /class|error|Error/.test(l)).slice(-20).join('\n'));
process.exit(Object.values(ok).every(Boolean) ? 0 : 1);
