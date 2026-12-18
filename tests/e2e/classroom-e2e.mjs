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
  env: { ...process.env, PORT: String(PORT), GEMINI_API_KEY: 'mock', ENV_FILE: 'tests/no-such.env', TEST_AVATAR: 'local', GEMINI_LIVE_WS_URL: `ws://127.0.0.1:${MOCK}/`, RECORDINGS_DIR: REC, CLASSROOM_DIR: CLASS, ANALYSIS_MOCK: '1', ACCESS_KEY: '', ADMIN_KEY: '' },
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
  setup: { profile: DEFAULT_PROFILES.maria, avatarMode: 'vidu', taskIds: ['naming', 'completion'], taskId: 'naming', backend: 'gemini', coach: { pace: true, face: true } },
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
  bothTasksListed: await ev(`[...document.querySelectorAll('#panel-task .task-pick')].map((b) => b.textContent).join('|') === '1A · Object namingnext|2C · Sentence completionto do'`),
  avatarIsVidu: await ev(`window.voiceLab.state.session.avatarMode === 'vidu'`),
};
log('student view:', JSON.stringify(studentView));
await screenshot('student-briefing');

// a session: start, one exchange, a task item with a cue and an outcome, end
const started = await ev(`(async () => { document.getElementById('startBtn').click(); for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 200)); if (window.voiceLab.rt.active) return true; } return false; })()`, true);
log('session active:', started);
await waitFor(`!document.getElementById('recBadge').hidden`, 10000);
const clickButton = (label) => ev(`(() => { const b = [...document.querySelectorAll('#panel-task button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); b?.click(); return Boolean(b); })()`, true);
await clickButton('Begin task');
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
// the first task done: the second comes next
await sleep(300);
await clickButton('Complete task');
await sleep(300);
const nextTask = {
  title: await ev(`[...document.querySelectorAll('#panel-task h3')].some((h) => h.textContent === 'Your tasks (1 of 2 done)')`),
  rows: await ev(`[...document.querySelectorAll('#panel-task .task-pick')].map((b) => b.textContent).join('|') === '✓A · Object namingdone|2C · Sentence completionnext'`),
  selected: await ev(`window.voiceLab.state.taskId === 'completion'`),
};
log('next task:', JSON.stringify(nextTask));
await screenshot('student-next-task');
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
// release through the page's own form, answering its own question (a dialog in the page: no confirm())
await ev(`window.confirm = () => { throw new Error('confirm() used'); }`);
await ev(`(() => { document.querySelector('.grade-text').value = 'You gave Maria time and cued her well. Next time, give the phonemic cue a moment earlier.'; document.querySelector('.grade-score-input').value = '8.5'; [...document.querySelectorAll('.review-grade button')].find((b) => /Release/.test(b.textContent)).click(); })()`, true);
const asked = await waitFor(`Boolean(document.querySelector('dialog.ask-dialog[open]')) && /Release this feedback and a score of 8.5/.test(document.querySelector('dialog.ask-dialog').textContent)`, 5000);
await screenshot('instructor-release-question');
await ev(`document.querySelector('dialog.ask-dialog .btn.primary').click()`, true);
const releasedNote = await waitFor(`/Released to Ana Lopez/.test(document.body.innerText)`);
await screenshot('instructor-released');
await send('Page.navigate', { url: `${BASE}/instructor.html#submissions` }, sessionId);
await waitFor(`/Released · 8.5/.test(document.body.innerText)`);
await screenshot('instructor-submissions');
await send('Page.navigate', { url: `${BASE}/instructor.html#students` }, sessionId);
await waitFor(`/Ana Lopez/.test(document.body.innerText)`);
await screenshot('instructor-students');
// the Students page in the browser: add a student, a new link and Remove (each asked in the page, not with confirm())
const clickBtn = (text) => ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)} && !x.disabled); b?.click(); return Boolean(b); })()`, true);
const answer = async (label) => {
  if (!(await waitFor(`Boolean(document.querySelector('dialog.ask-dialog[open]'))`, 3000))) return false;
  await ev(`[...document.querySelectorAll('dialog.ask-dialog button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`, true);
  await sleep(300);
  return true;
};
await ev(`(() => { document.querySelector('input[aria-label="Student name"]').value = 'Sam Reyes'; document.querySelector('input[aria-label="Student email"]').value = 'sam@example.edu'; document.querySelector('input[aria-label="Student name"]').form.requestSubmit(); })()`, true);
const added = await waitFor(`/Sam Reyes/.test(document.body.innerText) && /sam@example.edu/.test(document.body.innerText)`);
const rowButton = (who, text) => ev(`(() => { const row = [...document.querySelectorAll('tr')].find((r) => r.textContent.includes(${JSON.stringify(who)})); const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); b?.click(); return Boolean(b); })()`, true);
const oldToken = (await api('GET', '/api/class/students')).students.find((x) => x.name === 'Sam Reyes')?.token;
await rowButton('Sam Reyes', 'New link');
const newLinkAsked = await answer('Make a new link');
const newToken = (await api('GET', '/api/class/students')).students.find((x) => x.name === 'Sam Reyes')?.token;
await rowButton('Sam Reyes', 'Remove');
const removeCancelled = (await answer('Cancel')) && (await api('GET', '/api/class/students')).students.some((x) => x.name === 'Sam Reyes');
await rowButton('Sam Reyes', 'Remove');
const removed = (await answer('Remove')) && !(await api('GET', '/api/class/students')).students.some((x) => x.name === 'Sam Reyes');
const studentsPage = { added, newLink: newLinkAsked && Boolean(newToken) && newToken !== oldToken, removeCancelled, removed };
log('students page:', JSON.stringify(studentsPage));
await send('Page.navigate', { url: `${BASE}/instructor.html#assignments` }, sessionId);
await waitFor(`/Week 3: object naming/.test(document.body.innerText)`);
await screenshot('instructor-assignments');
// the Assignments page in the browser: a new assignment with two tasks ticked, then archived and restored
await ev(`(() => {
  const f = document.querySelector('form.assignment-form');
  f.querySelector('input[aria-label="Title"]').value = 'Week 5: fluency and naming with Ben';
  f.querySelector('select[aria-label="Patient"]').value = 'ben';
  for (const b of f.querySelectorAll('.task-checks input')) b.checked = ['fluency', 'naming'].includes(b.value);
  f.requestSubmit();
})()`, true);
const formMade = await waitFor(`/Week 5: fluency and naming with Ben/.test(document.body.innerText) && /Ben · Object naming [+] Word fluency/.test(document.body.innerText)`);
const made = (await api('GET', '/api/class/assignments')).assignments.find((a) => /Week 5/.test(a.title));
await ev(`(() => { const card = [...document.querySelectorAll('.assignment')].find((c) => /Week 5/.test(c.textContent)); [...card.querySelectorAll('button')].find((b) => b.textContent === 'Archive').click(); })()`, true);
const archivedOk = await waitFor(`/archived: students no longer see it/.test(document.body.innerText)`);
const archivedFlag = (await api('GET', '/api/class/assignments')).assignments.find((a) => /Week 5/.test(a.title))?.archived === true;
await ev(`(() => { const card = [...document.querySelectorAll('.assignment')].find((c) => /Week 5/.test(c.textContent)); [...card.querySelectorAll('button')].find((b) => b.textContent === 'Restore').click(); })()`, true);
const restoredOk = await waitFor(`/is open to students again/.test(document.body.innerText)`);
await ev(`(() => { const card = [...document.querySelectorAll('.assignment')].find((c) => /Week 5/.test(c.textContent)); [...card.querySelectorAll('button')].find((b) => b.textContent === 'Archive').click(); })()`, true); // out of the way of the student checks below
await waitFor(`/archived: students no longer see it/.test(document.body.innerText)`);
const assignmentsPage = { formMade, tasksStored: JSON.stringify(made?.setup?.taskIds) === '["naming","fluency"]' && made?.setup?.profile?.id === 'ben' && made?.setup?.avatarMode === 'vidu', archived: archivedOk && archivedFlag, restored: restoredOk };
log('assignments page:', JSON.stringify(assignmentsPage));

// the student again: the score and the feedback
await send('Page.navigate', { url: `${BASE}/?s=${student.token}` }, sessionId);
await waitFor(`document.getElementById('studentName').textContent === 'Ana Lopez'`);
await ev(`document.querySelector('[data-view=grades]').click()`, true);
const graded = await waitFor(`/8\\.5/.test(document.getElementById('gradesView').innerText) && /cued her well/.test(document.getElementById('gradesView').innerText)`);
const gradesText = await ev(`document.getElementById('gradesView').innerText`);
await screenshot('student-grades-released');

// a new assignment reaches the open student page by itself (every assignment goes to every student)
await ev(`document.querySelector('[data-view=practice]')?.click()`, true);
await api('POST', '/api/class/assignments', { title: 'Week 4: sentence completion', instructions: 'Complete the sentences with Ben.', setup: { profile: DEFAULT_PROFILES.ben, avatarMode: 'vidu', taskIds: ['completion'], backend: 'gemini', coach: { pace: true, face: true } } });
await ev(`document.dispatchEvent(new Event('visibilitychange'))`);
const newAssignment = await waitFor(`/Week 4: sentence completion/.test(document.getElementById('panel-task').innerText) && window.voiceLab.state.profileId === 'ben' && /New assignment/.test(document.getElementById('stageNotice').innerText)`, 10000);
log('new assignment picked up without a reload:', newAssignment);
await screenshot('student-new-assignment');

// a bad link
await send('Page.navigate', { url: `${BASE}/?s=${'x'.repeat(24)}` }, sessionId);
const badLink = await waitFor(`/not valid any more/.test(document.getElementById('panel-task').innerText) && document.getElementById('startBtn').disabled`);

// ---- a hosted copy (ACCESS_KEY and ADMIN_KEY set): the staff key runs the class; a student's link opens the lab
// and their own pages, never the class pages, and lists only its own recordings ----
const HPORT = 8828;
const HTMP = mkdtempSync(path.join(tmpdir(), 'vll-class-hosted-'));
const hosted = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(HPORT), GEMINI_API_KEY: 'mock', ENV_FILE: 'tests/no-such.env', TEST_AVATAR: 'local', GEMINI_LIVE_WS_URL: `ws://127.0.0.1:${MOCK}/`, RECORDINGS_DIR: path.join(HTMP, 'rec'), CLASSROOM_DIR: path.join(HTMP, 'class'), ANALYSIS_MOCK: '1', ACCESS_KEY: 'shared-key-123', ADMIN_KEY: 'staff-key-456' },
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

// the lab link (access key only) shows Class & grading; the class page asks for the staff key once and keeps it
await send('Page.navigate', { url: `${H}/?key=shared-key-123` }, sessionId);
const labButton = await waitFor(`(() => { const a = document.getElementById('classLink'); return a && a.offsetParent !== null && /key=shared-key-123/.test(a.href) && !/admin=/.test(a.href); })()`);
await ev(`document.getElementById('classLink').click()`);
const asksKey = await waitFor(`/Staff key needed/.test(document.body.innerText) && !!document.getElementById('staffKeyInput')`);
await ev(`(() => { const i = document.getElementById('staffKeyInput'); i.value = 'wrong-key'; i.form.requestSubmit(); })()`);
const wrongKey = await waitFor(`/did not work/.test(document.body.innerText)`);
await ev(`(() => { const i = document.getElementById('staffKeyInput'); i.value = 'staff-key-456'; i.form.requestSubmit(); })()`);
const keyWorks = await waitFor(`/Ben Ortiz|Submissions/.test(document.getElementById('classMain').innerText) && !/Staff key needed/.test(document.body.innerText)`);
const staffPrompt = {
  labButton,
  asksKey,
  wrongKey,
  keyWorks,
  keyNotInLinks: await ev(`!/admin=/.test(document.getElementById('labLink').href) && !/admin=/.test(location.href)`),
  forgetShown: await ev(`/Forget staff key/.test(document.querySelector('.top-status').innerText)`),
};
log('staff key prompt:', JSON.stringify(staffPrompt));

if (pageErrors.length) log('page errors:', pageErrors.slice(0, 5));
const ok = {
  hostedCopy: Object.values(hostedChecks).every(Boolean),
  staffKeyPrompt: Object.values(staffPrompt).every(Boolean),
  studentSeesOnlyPractice: Object.values(studentView).every(Boolean),
  sessionStarted: started,
  movesToNextTask: Object.values(nextTask).every(Boolean),
  submitted,
  submissionWithRecording: instructorSide.found && instructorSide.recordingParts >= 1,
  noVideoToTheAi: instructorSide.videoCopy === 'none' && !instructorSide.videoFileOnDisk && instructorSide.aiUsedVideo === false,
  evidenceArrived: instructorSide.turns >= 2 && instructorSide.items === 1,
  aiAnalysedTheRecord: instructorSide.aiStatus === 'done' && instructorSide.suggested != null && instructorSide.recordHasTurns && instructorSide.recordHasTask,
  awaitingOnly: /Awaiting review/.test(awaiting) && !/Mock/.test(awaiting) && !/\/ 10/.test(awaiting),
  reviewPage: reviewPage.shown && reviewPage.video && reviewPage.criteria === 6 && reviewPage.whatTheAiRead && /Mock feedback/.test(reviewPage.prefilled) && reviewPage.score !== '',
  released: releasedNote && asked,
  studentSeesGrade: graded && !/Mock/.test(gradesText),
  badLinkRefused: badLink,
  newAssignmentArrives: newAssignment,
  studentsPage: Object.values(studentsPage).every(Boolean),
  assignmentsPage: Object.values(assignmentsPage).every(Boolean),
  noPageErrors: pageErrors.length === 0,
};
log('RESULT', ok);
if (!Object.values(ok).every(Boolean)) console.log(serverLog.join('').split('\n').filter((l) => /class|error|Error/.test(l)).slice(-20).join('\n'));
process.exit(Object.values(ok).every(Boolean) ? 0 : 1);
