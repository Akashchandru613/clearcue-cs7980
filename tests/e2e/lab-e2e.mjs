// The lab (the instructor's and developer's page), feature by feature, offline: the mock Live server stands in for
// Gemini, the free 2D face for Vidu (TEST_AVATAR=local), no .env (ENV_FILE points at none, so no real key is ever
// used), temporary recordings and class folders, Chrome's fake camera and microphone.
// Covers: the tabs and the no-setup start; Patient (Maria/Ben and their voices, severity presets and rules, aphasia
// type, name, reset); Developer (Vidu photo and table objects, patient details, the prompt preview, the setup
// message, the connection, the reset question); Session; a session with typed turns, an interruption and every task
// (conversation, naming with hints, cues and all outcomes, the card buttons, fluency with the timer and a count,
// sentence completion, responsive naming); Evidence (transcript, task evidence, export, copy, feedback, event log);
// ending the session and its saved recording. Screenshots in test-output/lab-e2e.
//
//   node tests/e2e/lab-e2e.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-output', 'lab-e2e');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const PORT = 8836;
const MOCK = 8837;
const DEBUG = 9513;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)} s]`, ...m);

const TMP = mkdtempSync(path.join(tmpdir(), 'vll-lab-'));
const mock = spawn(process.execPath, ['tests/mock-live-server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(MOCK) }, stdio: 'ignore' });
const server = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), GEMINI_API_KEY: 'mock', ENV_FILE: 'tests/no-such.env', TEST_AVATAR: 'local', GEMINI_LIVE_WS_URL: `ws://127.0.0.1:${MOCK}/`, RECORDINGS_DIR: path.join(TMP, 'rec'), CLASSROOM_DIR: path.join(TMP, 'class'), ACCESS_KEY: '', ADMIN_KEY: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const serverLog = [];
server.stdout.on('data', (d) => serverLog.push(String(d)));
server.stderr.on('data', (d) => serverLog.push(String(d)));
const chrome = spawn(
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-lab-chrome-'))}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--window-size=1440,1000', 'about:blank'],
  { stdio: 'ignore' },
);
process.on('exit', () => {
  for (const p of [chrome, server, mock]) try { p.kill('SIGKILL'); } catch {}
  try { rmSync(TMP, { recursive: true, force: true }); } catch {}
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`${BASE}/api/config`)).ok) break; } catch {}
  await sleep(150);
}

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
await send('Browser.grantPermissions', { origin: BASE, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
let shot = 0;
const screenshot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(path.join(OUT, `${String(++shot).padStart(2, '0')}-${name}.png`), Buffer.from(r.result.data, 'base64'));
};
const waitFor = async (expr, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await ev(expr)) return true; } catch {}
    await sleep(150);
  }
  return false;
};

// ---- results ----
const results = [];
let area = '';
const check = (name, ok, detail = '') => {
  results.push({ area, name, ok: Boolean(ok), detail: String(detail ?? '') });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail && !ok ? `: ${detail}` : ''}`);
};
const section = (name) => { area = name; log(name); };

// ---- page helpers ----
const tab = (t) => ev(`document.querySelector('[data-tab=${t}]').click()`, true);
const prompt = () => ev(`[...document.querySelectorAll('#dev-prompt textarea')].find((t) => t.readOnly)?.value ?? ''`);
const saved = () => ev(`(() => { const s = JSON.parse(localStorage.getItem('voice-live-lab:v1')); return { ...s.profiles[s.profileId], profileId: s.profileId, session: s.session }; })()`);
const selectIn = (root, optionValue, value) => ev(`(() => {
  const s = [...document.querySelectorAll(${JSON.stringify(root + ' select')})].find((x) => [...x.options].some((o) => o.value === ${JSON.stringify(optionValue)}));
  if (!s) return false;
  s.value = ${JSON.stringify(value)};
  s.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`, true);
const selectByLabel = (label, value) => ev(`(() => {
  const f = [...document.querySelectorAll('.field')].find((x) => x.querySelector('select') && (x.querySelector('.label')?.textContent ?? '').startsWith(${JSON.stringify(label)}));
  if (!f) return false;
  const s = f.querySelector('select');
  s.value = ${JSON.stringify(value)};
  s.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`, true);
const clickText = (root, text, exact = true) => ev(`(() => {
  const b = [...document.querySelectorAll(${JSON.stringify(root + ' button')})].find((x) => ${exact ? `x.textContent.trim() === ${JSON.stringify(text)}` : `x.textContent.includes(${JSON.stringify(text)})`});
  if (!b || b.disabled) return false;
  b.click();
  return true;
})()`, true);
const stageName = () => ev(`document.getElementById('stageName').textContent + ' | ' + (document.body.innerText.match(/Vidu S2 · \\w+/)?.[0] ?? '')`);

// ===========================================================================
await send('Page.navigate', { url: `${BASE}/` }, sessionId);
await waitFor(`Boolean(window.voiceLab) && document.querySelectorAll('#panel-patient select').length > 0`);
await sleep(1200); // the Vidu photos and their objects load

section('Start: no setup needed');
check('five tabs: Patient, Session, Task, Evidence, Developer', (await ev(`[...document.querySelectorAll('.tabs button')].map((b) => b.textContent).join(',')`)) === 'Patient,Session,Task,Evidence,Developer');
check('Maria is the patient', (await ev(`window.voiceLab.state.profileId`)) === 'maria');
check('Vidu S2 is the avatar', (await ev(`window.voiceLab.state.session.avatarMode`)) === 'vidu', await ev(`window.voiceLab.state.session.avatarMode`));
check('the stage shows Maria on Vidu', /Vidu S2 · Maria/.test(await stageName()), await stageName());
check('Start session is enabled straight away', await ev(`!document.getElementById('startBtn').disabled`));
await screenshot('start');

section('Patient tab');
await tab('patient');
check('patients offered: Ben and Maria', (await ev(`[...document.querySelector('#panel-patient select').options].map((o) => o.value).sort().join(',')`)) === 'ben,maria');
await selectIn('#panel-patient', 'ben', 'ben');
await sleep(500);
let p = await saved();
check('Ben: male voice (Algenib)', p.profileId === 'ben' && p.voice === 'Algenib', `${p.profileId} ${p.voice}`);
check('Ben: the stage switches to Ben', /Vidu S2 · Ben/.test(await stageName()), await stageName());
check("Ben: the prompt is Ben's", /role-playing Ben/.test(await prompt()));
await selectIn('#panel-patient', 'maria', 'maria');
await sleep(500);
p = await saved();
check('Maria: female voice (Sulafat)', p.profileId === 'maria' && p.voice === 'Sulafat', `${p.profileId} ${p.voice}`);
check('severe by default, with the struggling wording', p.severity === 'severe' && /Never brisk, never fluent/.test(await prompt()) && /Never a complete, fluent sentence/.test(await prompt()));
await selectIn('#panel-patient', 'moderate', 'mild');
await sleep(300);
p = await saved();
let text = await prompt();
check('mild: typical numbers applied (word finding 35, naming 80)', p.wordFinding === 35 && p.namingAccuracy === 80, `${p.wordFinding} ${p.namingAccuracy}`);
check('mild: the prompt says mild, 4–8 words, nothing severe', /HOW SEVERE IT IS \(mild\)/.test(text) && /four to eight words/.test(text) && !/never fluent/.test(text));
check('mild: the Developer sliders follow', /Word-finding difficulty35%/.test(await ev(`document.getElementById('dev-patient').textContent`)));
await selectIn('#panel-patient', 'moderate', 'moderate');
await sleep(300);
text = await prompt();
check('moderate: 2–5 word phrases', /HOW SEVERE IT IS \(moderate\)/.test(text) && /two to five words/.test(text));
await selectIn('#panel-patient', 'broca', 'wernicke');
await sleep(300);
p = await saved();
check("aphasia type → Wernicke's: fluent speech rate and fluent rules", /about normal/.test(p.speechRate) && /go off track/.test(await prompt()), p.speechRate);
await selectIn('#panel-patient', 'broca', 'broca');
await selectIn('#panel-patient', 'moderate', 'severe');
await sleep(300);
p = await saved();
check('back to severe: naming 15, the struggling voice', p.namingAccuracy === 15 && /every sound costs work/.test(await prompt()));
await ev(`(() => { const i = [...document.querySelectorAll('#panel-patient input')].find((x) => x.value === 'Maria'); i.value = 'Maria Test'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`, true);
await sleep(300);
check('name edit: the stage name follows', /Maria Test/.test(await stageName()), await stageName());
check('Reset profile: back to the built-in Maria', (await clickText('#panel-patient', 'Reset profile')) && (await sleep(300), (await saved()).name === 'Maria'));
await screenshot('patient');

section('Developer tab');
await tab('developer');
await sleep(300);
const devGroups = await ev(`[...document.querySelectorAll('#panel-developer h3')].map((h) => h.textContent)`);
check('groups: settings, Vidu, patient details, connection…, system prompt', ['Developer settings', 'Vidu S2', 'Patient details: Maria', 'Connection', 'Turn-taking', 'What the patient senses', 'Patient behavior', 'Setup message', 'System prompt'].every((g) => devGroups.includes(g)), devGroups.join(' | '));
check("Vidu: Maria's reference photo is shown", await ev(`[...document.querySelectorAll('#dev-vidu img')].some((i) => /reference\\/maria/.test(i.src) && i.naturalWidth > 0)`));
const tableItems = await ev(`(document.getElementById('dev-vidu').innerText.match(/tissue box|clipboard|pen|picture card|paper cup|stethoscope|brochure|hand sanitizer|pen holder|folder/g) ?? []).length`);
check('Vidu: the objects on her table are listed', tableItems >= 10, `${tableItems} mentions`);
check('perseveration setting found', await selectByLabel('Perseveration', 'none'));
await sleep(200);
check('perseveration None: the rule leaves the prompt', !/Perseveration: /.test(await prompt()));
await selectByLabel('Perseveration', 'occasional');
await sleep(200);
check('perseveration Occasional: the rule is back', /Perseveration: Now and then/.test(await prompt()));
await selectByLabel('Counting', 'intact');
await sleep(200);
check('counting Almost fluent: the prompt says so', /almost fluently/.test(await prompt()));
await selectByLabel('Counting', 'mixed');
await sleep(200);
text = await prompt();
check('counting Right some tries: wrong ones put right with a cue', /Never be right every time, and never wrong every time/.test(text) && /never in a smooth run/.test(text));
check('the prompt carries the mood rule and the expression codes', /MOOD \(the whole session/.test(text) && /use 2 \(happy\) only for the reply right after the student compliments/.test(text));
check('the prompt lists the table objects', /pick up|table/i.test(text));
await clickText('#dev-session', 'Show / refresh setup JSON');
await sleep(200);
check('setup message shows the model and the tool', /set_patient_state/.test(await ev(`document.getElementById('dev-session').textContent`)));
check('connection: choose the Gemini API backend', await selectIn('#dev-session', 'gemini', 'gemini'));
await clickText('#panel-developer', 'Reset all settings to defaults');
const asked = await waitFor(`Boolean(document.querySelector('dialog.ask-dialog[open]'))`, 3000);
await screenshot('developer-reset-question');
await ev(`[...document.querySelectorAll('dialog.ask-dialog button')].find((b) => b.textContent === 'Cancel').click()`, true);
await sleep(200);
check('reset asks in the page, and Cancel keeps the settings', asked && !(await ev(`Boolean(document.querySelector('dialog.ask-dialog'))`)) && (await saved()).session.backend === 'gemini');

section('Session tab');
await tab('session');
const sessGroups = await ev(`[...document.querySelectorAll('#panel-session h3')].map((h) => h.textContent)`);
check('groups: recording, feedback, movements, expression', sessGroups.length === 4 && /recording/i.test(sessGroups[0]), sessGroups.join(' | '));
check('nothing technical left in the Session tab', !sessGroups.some((g) => /Connection|Turn-taking|Setup message/.test(g)));

section('A session (mock Gemini, free test avatar)');
const started = await ev(`(async () => { document.getElementById('startBtn').click(); for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 150)); if (window.voiceLab.rt.active) return true; } return false; })()`, true);
check('Start session connects', started, await ev(`document.getElementById('connBadge').textContent`));
check('the status says Connected', /Connected/.test(await ev(`document.getElementById('connBadge').textContent`)));
check('recording badge shows', await waitFor(`!document.getElementById('recBadge').hidden`, 8000));
check('End session and Mute mic are enabled', await ev(`!document.getElementById('stopBtn').disabled && !document.getElementById('muteBtn').disabled`));
await ev(`(() => { const i = document.getElementById('textInput'); i.value = 'Hello Maria, how are you?'; document.getElementById('textForm').requestSubmit(); })()`, true);
check('a typed turn gets a spoken reply', await waitFor(`window.voiceLab.evidence.turns.some((t) => t.role === 'patient' && t.text.trim())`, 10000));
check('the reply carries emotion and motion codes', /emotion 6/.test(await ev(`document.getElementById('stageCodes').textContent`)), await ev(`document.getElementById('stageCodes').textContent`));
await ev(`(() => { const i = document.getElementById('textInput'); i.value = 'interrupt test'; document.getElementById('textForm').requestSubmit(); })()`, true);
check('an interruption is handled and logged', await waitFor(`window.voiceLab.evidence.events.some((e) => e.type === 'interrupted' || e.type === 'interrupt')`, 8000));
await ev(`document.getElementById('muteBtn').click()`, true);
const muted = await ev(`document.getElementById('muteBtn').getAttribute('aria-pressed') === 'true'`);
await ev(`document.getElementById('muteBtn').click()`, true);
check('Mute mic toggles', muted && (await ev(`document.getElementById('muteBtn').getAttribute('aria-pressed') === 'false'`)));
await screenshot('session');

section('Tasks');
await tab('task');
const pickTask = (taskId) => selectIn('#panel-task', 'naming', taskId);
const outcome = (label) => ev(`(() => { const b = [...document.querySelectorAll('#panel-task .chip')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b || b.disabled) return false; b.click(); return true; })()`, true);
const taskRecords = () => ev(`window.voiceLab.evidence.taskEvidence.length`);
const done = (taskId) => ev(`Boolean(window.voiceLab.evidence.taskProgress[${JSON.stringify(taskId)}]?.completed)`);

await pickTask('conversation');
await clickText('#panel-task', 'Begin task');
await sleep(300);
check('conversation: begins (stage direction sent)', await ev(`window.voiceLab.evidence.events.some((e) => e.type === 'task_start' && e.taskId === 'conversation')`));
await clickText('#panel-task', 'Complete task');
check('conversation: completes', await done('conversation'));

await pickTask('naming');
await clickText('#panel-task', 'Begin task');
await sleep(400);
check('naming: item 1 of 11 with its picture', /Item 1 of 11/.test(await ev(`document.getElementById('panel-task').textContent`)));
check('naming: the picture goes on the card on her table', await ev(`Boolean(document.querySelector('.stage canvas, .stage img.stimulus, #stimulus, .stimulus')) || window.voiceLab.rt.cardShown === true || window.voiceLab.evidence.events.some((e) => e.type === 'stimulus')`));
const hint1 = await clickText('#panel-task', 'Hint (1 of', false);
await sleep(150);
const hint2 = await clickText('#panel-task', 'Hint (2 of', false);
await sleep(150);
check('naming: Hint reveals the cues one by one', hint1 && hint2 && /Cue 2 ·/.test(await ev(`document.getElementById('panel-task').textContent`)));
const cueOk = await outcome('Phonemic');
await sleep(150);
check('naming: a cue is logged for the item', cueOk && /1 cue logged/.test(await ev(`document.getElementById('panel-task').textContent`)));
check('naming: Show card again / Hide card work', (await clickText('#panel-task', 'Show card again')) && (await clickText('#panel-task', 'Hide card')));
await outcome('Correct after cue');
await sleep(200);
check('naming: the outcome moves on to item 2', /Item 2 of 11/.test(await ev(`document.getElementById('panel-task').textContent`)));
for (const [i, label] of ['Correct (independent)', 'Error / paraphasia', 'No response', 'Correct (independent)', 'Correct (independent)', 'Correct (independent)', 'Correct (independent)', 'Correct (independent)', 'Correct (independent)', 'Correct (independent)'].entries()) {
  if (!(await outcome(label))) { check(`naming: outcome for item ${i + 2}`, false); break; }
  await sleep(120);
}
check('naming: all 11 recorded, every outcome type used', /All items recorded/.test(await ev(`document.getElementById('panel-task').textContent`)) && (await taskRecords()) === 11);
check('naming: each record has the target, outcome, cues and her reply', await ev(`(() => { const r = window.voiceLab.evidence.taskEvidence[0]; return r.target === 'shirt' && r.outcome === 'correct_cued' && r.cues.length === 1 && r.hints.length === 2 && 'patientResponse' in r; })()`));
await clickText('#panel-task', 'Complete task');
check('naming: completes', await done('naming'));
await screenshot('task-naming');

await pickTask('fluency');
await clickText('#panel-task', 'Begin task');
await sleep(300);
check('fluency: the category prompt shows', /Name as many animals/.test(await ev(`document.getElementById('panel-task').textContent`)));
await clickText('#panel-task', 'Start timer');
await sleep(1600);
check('fluency: the 60 s timer counts down', await ev(`/(^|\\D)5[0-9] s/.test(document.getElementById('panel-task').textContent)`), await ev(`document.getElementById('panel-task').textContent.match(/\\d+ s/)?.[0]`));
await ev(`(() => { const i = document.querySelector('#panel-task input[type=number]'); i.value = '7'; })()`);
await clickText('#panel-task', 'Record count');
await sleep(200);
check('fluency: the count is recorded', await ev(`window.voiceLab.evidence.taskEvidence.some((r) => r.taskId === 'fluency' && r.count === 7)`));
await clickText('#panel-task', 'Complete task');
check('fluency: completes (part done)', await done('fluency'));

for (const [taskId, label, sample] of [['completion', 'completion', 'When it rains'], ['responsive', 'responsive', 'What do you use to cut paper']]) {
  await pickTask(taskId);
  await clickText('#panel-task', 'Begin task');
  await sleep(300);
  check(`${label}: the first item shows`, (await ev(`document.getElementById('panel-task').textContent`)).includes(sample));
  let n = 0;
  while (n < 15 && (await outcome('Correct (independent)'))) { n++; await sleep(120); }
  check(`${label}: every item recorded`, /All items recorded/.test(await ev(`document.getElementById('panel-task').textContent`)), `${n} items`);
  await clickText('#panel-task', 'Complete task');
  check(`${label}: completes`, await done(taskId));
}

section('Evidence tab');
await tab('evidence');
await sleep(400);
const evText = await ev(`document.getElementById('panel-evidence').innerText`);
check('the transcript and turn stats show', await ev(`window.voiceLab.evidence.turns.length >= 2`) && /turn/i.test(evText));
check('the event log shows', /Event log/i.test(evText));
await ev(`window.__downloads = []; const _c = URL.createObjectURL; URL.createObjectURL = (b) => (window.__downloads.push(b.size), _c(b));`);
await clickText('#panel-evidence', 'Export evidence JSON');
await sleep(300);
check('Export evidence JSON makes a file', await ev(`window.__downloads.some((n) => n > 500)`));
await clickText('#panel-evidence', 'Copy transcript');
await sleep(300);
check('Copy transcript copies it', /Maria|Hello/.test(await ev(`navigator.clipboard.readText().catch(() => '')`)));
await clickText('#panel-evidence', 'Generate feedback');
const fbSettled = await waitFor(`/error|failed|invalid|not|could|API key/i.test(document.getElementById('panel-evidence').innerText.split('Generate feedback')[1] ?? '') || /Strengths|feedback/i.test([...document.querySelectorAll('#panel-evidence .note, #panel-evidence pre')].map((x) => x.textContent).join(' '))`, 20000);
check('Generate feedback answers (here: a clear error, as there is no real key)', fbSettled && pageErrors.length === 0);
await screenshot('evidence');

section('Ending the session');
await ev(`document.getElementById('stopBtn').click()`, true);
check('End session stops it', await waitFor(`!window.voiceLab.rt.active && /Offline/.test(document.getElementById('connBadge').textContent)`, 10000));
let recs = [];
for (let i = 0; i < 60 && !recs.length; i++) {
  recs = (await (await fetch(`${BASE}/api/recordings`)).json()).recordings ?? [];
  if (!recs.length) await sleep(500);
}
check('the recording is saved on the server', recs.length >= 1, JSON.stringify(recs[0] ?? {}).slice(0, 120));
await tab('evidence');
check('the recording is listed in Evidence, playable', await waitFor(`Boolean(document.querySelector('#panel-evidence video, #panel-evidence a[href*="/recordings/"]'))`, 15000));
const recUrl = await ev(`document.querySelector('#panel-evidence video')?.src || document.querySelector('#panel-evidence a[href*="/recordings/"]')?.href || ''`);
check('the recording file downloads', recUrl && (await fetch(recUrl)).ok, recUrl);
await screenshot('ended');

section('Page');
check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

// ---- report ----
const failed = results.filter((r) => !r.ok);
const md = ['# Lab end-to-end check', '', `${results.length - failed.length} of ${results.length} passed`, '', '| Area | Check | Result |', '|---|---|---|', ...results.map((r) => `| ${r.area} | ${r.name} | ${r.ok ? 'pass' : `**FAIL** ${r.detail}`} |`)].join('\n');
writeFileSync(path.join(OUT, 'report.md'), md);
log(`RESULT ${results.length - failed.length}/${results.length} passed`);
if (failed.length) console.log(serverLog.join('').split('\n').filter((l) => /error|Error/.test(l)).slice(-15).join('\n'));
process.exit(failed.length ? 1 : 0);
