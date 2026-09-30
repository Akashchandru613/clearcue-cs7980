// End-to-end checks of every app feature against the real services: Gemini Live on Agent
// Platform and HeyGen LiveAvatar (free sandbox unless --heygen-real), in headless Chrome with a
// simulated microphone (spoken questions played through the app's own mic path).
//
//   node tests/e2e/features.mjs [--only=a,b] [--heygen-real]   → test-output/e2e/report.md
//
// Speech checks: Gemini's reply audio (tapped from the page's websocket) and, in HeyGen mode,
// the avatar's own voice are transcribed with /api/transcribe and compared with the on-screen
// transcript, word by word (fillers ignored).

import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-output', 'e2e');
mkdirSync(OUT, { recursive: true });
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const only = args.only ? String(args.only).split(',') : null;
const PORT = 8812;
const DEBUG = 9480;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SANDBOX = 'dd73ea75-1218-4ef3-92ce-606d5f7fbc0a';

// ---- spoken questions (macOS TTS, 24 kHz WAV) ------------------------------------------
const SPEECH = path.join(tmpdir(), 'vll-e2e-speech');
mkdirSync(SPEECH, { recursive: true });
const QUESTIONS = {
  feeling: 'Hi, how are you feeling today?',
  count: 'Can you count from one to ten for me?',
  key: 'What is this? You use it to open a door.',
  family: 'Tell me about your family and what you like to do.',
  stop: 'Wait, stop for a moment please.',
};
const wavB64 = {};
for (const [k, q] of Object.entries(QUESTIONS)) {
  const f = path.join(SPEECH, `${k}.wav`);
  if (!existsSync(f)) {
    execFileSync('say', ['-v', 'Samantha', '-o', path.join(SPEECH, `${k}.aiff`), q]);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@24000', '-c', '1', path.join(SPEECH, `${k}.aiff`), f]);
  }
  wavB64[k] = readFileSync(f).toString('base64');
}

// ---- words (the same comparison the app uses) -------------------------------------------
const { speechWords: words, wordMatch: match, transcriptRecall: recall } = await import(path.join(ROOT, 'public/js/audio-io.js'));

// ---- server and browser -------------------------------------------------------------------
const serverLog = [];
const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', (d) => serverLog.push(...String(d).split('\n').filter(Boolean)));
server.stderr.on('data', (d) => serverLog.push(...String(d).split('\n').filter(Boolean)));
const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'vll-e2e-'))}`, '--no-first-run', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--window-size=1280,860', 'about:blank'], { stdio: 'ignore' });
const cleanup = () => {
  try { chrome.kill('SIGKILL'); } catch {}
  try { server.kill('SIGKILL'); } catch {}
};
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`http://127.0.0.1:${PORT}/api/config`)).ok) break; } catch {}
  await sleep(150);
}
const config = await (await fetch(`http://127.0.0.1:${PORT}/api/config`)).json();
let version;
for (let i = 0; i < 100 && !version; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${DEBUG}/json/version`)).json(); } catch { await sleep(150); }
}
const cdp = new WebSocket(version.webSocketDebuggerUrl, { maxPayload: 512 * 1024 * 1024 });
await new Promise((r) => cdp.once('open', r));
let msgId = 0;
const pending = new Map();
const pageErrors = [];
cdp.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 200));
});
const send = (method, params = {}, sessionId) => new Promise((r) => {
  const i = ++msgId;
  pending.set(i, r);
  cdp.send(JSON.stringify({ id: i, method, params, sessionId }));
});

/** A fresh page (own storage) with the given saved settings, a simulated mic and a websocket tap. */
async function openApp(settings, { echo = 0 } = {}) {
  const { result: { browserContextId } } = await send('Target.createBrowserContext');
  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
  const ev = async (expr, timeoutMs = 120000) => {
    const r = await Promise.race([send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId), sleep(timeoutMs).then(() => ({ timeout: true }))]);
    if (r.timeout) throw new Error(`timed out: ${expr.slice(0, 80)}`);
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text).slice(0, 300));
    return r.result?.result?.value;
  };
  await send('Runtime.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      if (!sessionStorage.__set) { sessionStorage.__set = 1; localStorage.setItem('voice-live-lab:v1', ${JSON.stringify(JSON.stringify(settings))}); }
      // simulated microphone: faint room noise + __say() + optional echo of the avatar's voice
      const ctx = new AudioContext({ sampleRate: 48000 });
      const dest = ctx.createMediaStreamDestination();
      const noise = ctx.createBufferSource(); const nb = ctx.createBuffer(1, 48000, 48000); const nd = nb.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = (Math.random() * 2 - 1) * 0.0015;
      noise.buffer = nb; noise.loop = true; noise.connect(dest); noise.start();
      navigator.mediaDevices.getUserMedia = async () => { await ctx.resume(); return dest.stream; };
      window.__say = async (b64) => { await ctx.resume(); const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); const buf = await ctx.decodeAudioData(bytes.buffer); const s = ctx.createBufferSource(); s.buffer = buf; s.connect(dest); s.start(); return buf.duration; };
      window.__echo = ${echo};
      setInterval(() => { const el = document.querySelector('audio[data-heygen]'); if (window.__echo > 0 && el && el.srcObject && !el.__tapped) { el.__tapped = true; const src = ctx.createMediaStreamSource(el.srcObject); const g = ctx.createGain(); g.gain.value = window.__echo; src.connect(g).connect(dest); } }, 200);
      // websocket tap: Gemini's reply audio per turn
      window.__replies = [[]];
      const Native = window.WebSocket;
      window.WebSocket = class extends Native {
        constructor(...a) {
          super(...a);
          if (String(a[0]).includes('/live')) this.addEventListener('message', async (e) => {
            const text = typeof e.data === 'string' ? e.data : await e.data.text();
            if (!text.includes('serverContent')) return;
            try {
              const sc = JSON.parse(text).serverContent;
              for (const p of sc?.modelTurn?.parts ?? []) if (p.inlineData?.data && /audio/.test(p.inlineData.mimeType ?? '')) window.__replies.at(-1).push(p.inlineData.data);
              if ((sc?.turnComplete || sc?.interrupted) && window.__replies.at(-1).length) window.__replies.push([]);
            } catch {}
          });
        }
      };
      // downloads (evidence export)
      window.__downloads = [];
      const origCreate = URL.createObjectURL;
      URL.createObjectURL = (b) => { if (b instanceof Blob) b.text().then((t) => window.__downloads.push(t)); return origCreate(b); };
    `,
  }, sessionId);
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` }, sessionId);
  for (let i = 0; i < 200; i++) {
    await sleep(150);
    try { if (await ev('Boolean(window.voiceLab && window.voiceLab.rt.config)', 2000)) break; } catch {}
  }
  const page = {
    ev,
    async close() {
      try { await ev(`(() => { const b = document.getElementById('stopBtn'); if (!b.disabled) b.click(); })()`, 5000); } catch {}
      await sleep(1500);
      await send('Target.closeTarget', { targetId });
      await send('Target.disposeBrowserContext', { browserContextId });
    },
    tab: (name) => ev(`document.querySelector('[data-tab=${name}]').click()`),
    clickText: (text, scope = 'body') => ev(`(() => { const b = [...document.querySelectorAll('${scope} button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) return false; b.click(); return true; })()`),
    start: () => ev(`(async () => { document.getElementById('startBtn').click(); for (let i = 0; i < 150; i++) { await new Promise((r) => setTimeout(r, 200)); if (window.voiceLab.rt.active) return true; if (!document.getElementById('stageNotice').hidden && !window.voiceLab.rt.connecting) return false; } return window.voiceLab.rt.active; })()`, 60000),
    notice: () => ev(`document.getElementById('stageNotice').hidden ? '' : document.getElementById('stageNotice').innerText`),
    say: (k) => ev(`window.__say(${JSON.stringify(wavB64[k])})`),
    type: (text) => ev(`(() => { const i = document.getElementById('textInput'); i.value = ${JSON.stringify(text)}; document.getElementById('textForm').requestSubmit(); })()`),
    /** wait until n patient replies have finished (turn closed and, when audible, playback ended) */
    waitReplies: (n, timeoutMs = 45000) => ev(`(async () => {
      const t0 = performance.now();
      const done = () => { const ev = window.voiceLab.evidence.toJSON(); const closed = ev.turns.filter((t) => t.role === 'patient' && t.endedAt != null).length; return closed >= ${n} && !window.voiceLab.rt.patientSpeaking; };
      while (performance.now() - t0 < ${timeoutMs}) { if (done()) break; await new Promise((r) => setTimeout(r, 250)); }
      await new Promise((r) => setTimeout(r, 1500));
      return done();
    })()`, timeoutMs + 10000),
    evidence: () => ev(`(() => { const e = window.voiceLab.evidence.toJSON(); return { trace: e.events.filter((x) => /playback|speech_check|liveavatar|audio_failed|interrupt/.test(x.type)).map((x) => x.type + '@' + Math.round(x.t ?? x.at ?? 0) + (x.message ? ':' + x.message : '') + (x.data?.message ? ':' + x.data.message : '')), turns: e.turns.map((t) => ({ role: t.role, text: (t.text ?? '').trim(), interrupted: Boolean(t.interrupted), avatarSaid: t.avatarSaid ?? null, avatarMatch: t.avatarMatch ?? null, emotionCode: t.emotionCode ?? null, latencyMs: t.latencyMs ?? null })), events: e.events.map((x) => x.type) }; })()`),
    /** transcribe Gemini's reply audio (tapped) for each reply */
    async geminiSaid() {
      const replies = await ev(`window.__replies.filter((r) => r.length)`);
      const out = [];
      for (const chunks of replies) {
        const pcm = Buffer.concat(chunks.map((c) => Buffer.from(c, 'base64')));
        out.push(await transcribe(pcm, 24000));
      }
      return out;
    },
  };
  return page;
}

async function transcribe(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  const r = await fetch(`http://127.0.0.1:${PORT}/api/transcribe`, { method: 'POST', headers: { 'Content-Type': 'application/json', origin: `http://127.0.0.1:${PORT}` }, body: JSON.stringify({ audio: Buffer.concat([h, pcm]).toString('base64') }) });
  const j = await r.json();
  return j.text ?? `(transcription failed: ${j.error})`;
}

const settingsFor = (o = {}) => ({
  session: { backend: 'vertex', model: 'gemini-3.8-live', avatarMode: '3d', vadMode: 'auto', speakerSafe: true, bargeIn: true, heygen: { quality: 'high', sandbox: true, checkSpeech: true }, ...o.session },
  profileId: o.profileId ?? 'maria',
  ...(o.tuning3d ? { tuning3d: o.tuning3d } : {}),
  ...(o.taskId ? { taskId: o.taskId } : {}),
});

// ---- checks ---------------------------------------------------------------------------------
const results = [];
function record(name, checks, detail = '') {
  const pass = checks.every((c) => c.ok);
  results.push({ name, pass, checks, detail });
  console.log(`${pass ? '✓' : '✗'} ${name}`);
  for (const c of checks) if (!c.ok || args.verbose) console.log(`    ${c.ok ? '·' : '✗'} ${c.what}${c.info ? ` — ${c.info}` : ''}`);
}
const ok = (what, cond, info = '') => ({ what, ok: Boolean(cond), info });

/** Compare each reply: on-screen transcript vs Gemini's audio (and the HeyGen avatar's, if any). */
async function speechChecks(page, ev, { heygen = false } = {}) {
  const out = [];
  if (heygen) {
    // the app allows transcription 20 s plus one retry, so wait past that
    await page.ev(`(async () => { for (let i = 0; i < 100; i++) { const t = window.voiceLab.evidence.toJSON().turns.filter((x) => x.role === 'patient' && x.text && !x.audioFailed); if (t.every((x) => x.avatarSaid != null)) return; await new Promise((r) => setTimeout(r, 500)); } })()`, 60000);
    ev = await page.evidence();
  }
  const patient = ev.turns.filter((t) => t.role === 'patient' && t.text);
  const said = await page.geminiSaid();
  const failed = ev.events.filter((e) => e === 'audio_failed').length;
  out.push(ok('no genuine reply flagged as broken audio', failed === 0, `${failed} flagged; tapped replies: ${(await page.ev(`window.__replies.filter((r) => r.length).map((r) => (r.reduce((n, c) => n + c.length * 0.75, 0) / 48000).toFixed(1) + ' s').join(', ')`))}`));
  patient.forEach((t, i) => {
    const g = said[i] ?? '';
    const m = recall(t.text, g);
    out.push(ok(`reply ${i + 1}: Gemini's voice says the transcript's words`, m >= 0.8, `${Math.round(m * 100)}% · transcript "${t.text}" · voice "${g}"`));
    if (heygen) out.push(ok(`reply ${i + 1}: the HeyGen avatar says them too`, (t.avatarMatch ?? 0) >= 0.8, `${Math.round((t.avatarMatch ?? 0) * 100)}% · avatar "${t.avatarSaid ?? '(no check)'}"`));
    if (heygen && t.avatarSaid == null) out.push(ok(`reply ${i + 1}: speech-check trace`, false, JSON.stringify(ev.trace)));
  });
  return out;
}

const scenarios = {
  async '3d-voice-maria'() {
    const page = await openApp(settingsFor({ profileId: 'maria' }));
    const c = [ok('session starts', await page.start(), await page.notice())];
    await sleep(800);
    for (const q of ['feeling', 'count']) {
      await page.say(q);
      await page.waitReplies(q === 'feeling' ? 1 : 2);
    }
    const ev = await page.evidence();
    const learner = ev.turns.filter((t) => t.role === 'learner');
    c.push(ok('Gemini hears the spoken questions', learner.length >= 2 && match(learner[0]?.text, QUESTIONS.feeling) >= 0.6 && match(learner[1]?.text, QUESTIONS.count) >= 0.6, learner.map((t) => `"${t.text}"`).join(' · ')));
    const replies = ev.turns.filter((t) => t.role === 'patient');
    c.push(ok('Maria answers each question', replies.filter((t) => t.text).length >= 2, replies.map((t) => `"${t.text}"`).join(' · ')));
    c.push(ok('Maria stays brief (≤ 10 words a reply)', replies.every((t) => words(t.text).length <= 10)));
    c.push(ok('Maria does not count to ten on her own', !/ten|10/i.test(replies[1]?.text ?? '')));
    c.push(ok('emotion/motion codes arrive', replies.every((t) => t.emotionCode != null)));
    c.push(ok('her voice plays (3D, local audio)', ev.events.filter((e) => e === 'playback_start').length >= 2));
    c.push(ok('no reply was cut as a drone', !ev.events.includes('drone_cut')));
    c.push(...(await speechChecks(page, ev)));
    c.push(ok('lip sync got the words', await page.ev(`(window.voiceLab.rt.lipsync?.words?.length ?? 0) > 0`)));
    await page.close();
    record('3D patient · Maria · spoken questions', c);
  },

  async 'saved-low-temperature'() {
    // the settings the user's Chrome had saved: Ben on Achernar, temperature override 0.15, short VAD
    const page = await openApp(settingsFor({ profileId: 'ben', session: { temperatureOverride: true, temperature: 0.15, prefixPaddingMs: 220, silenceDurationMs: 550 } }));
    const c = [ok('the page explains that the saved temperature was switched off', /saved temperature \(0\.15\) was switched off/.test(await page.notice()), await page.notice())];
    c.push(ok('the override is off and saved that way', await page.ev(`!window.voiceLab.state.session.temperatureOverride && !JSON.parse(localStorage.getItem('voice-live-lab:v1')).session.temperatureOverride`)));
    c.push(ok('the setup sends no temperature', await page.ev(`window.voiceLab.buildSetup().setup.generationConfig.temperature === undefined`)));
    await page.ev(`window.voiceLab.state.profiles.ben.voice = 'Achernar'`);
    c.push(ok('session starts', await page.start(), await page.notice()));
    await sleep(800);
    for (const [i, q] of ['feeling', 'family', 'count'].entries()) {
      await page.say(q);
      await page.waitReplies(i + 1);
    }
    const ev = await page.evidence();
    const replies = ev.turns.filter((t) => t.role === 'patient');
    c.push(ok('Ben answers each spoken question', replies.filter((t) => t.text).length >= 3, replies.map((t) => `"${t.text}"`).join(' · ')));
    c.push(ok('no reply broke (drone, silence or no audio)', !ev.events.includes('audio_failed') && !ev.events.includes('drone_cut'), ev.events.filter((e) => /audio_failed|drone/.test(e)).join(' ')));
    c.push(...(await speechChecks(page, ev)));
    // an old page that still sends 0.15 is raised by the relay
    await page.ev(`new Promise((resolve) => { const ws = new WebSocket('ws://' + location.host + '/live?backend=vertex'); ws.onopen = () => ws.send(JSON.stringify({ setup: { model: 'gemini-3.8-live', generationConfig: { responseModalities: ['AUDIO'], temperature: 0.15 } } })); ws.onmessage = () => { ws.close(); resolve(); }; setTimeout(resolve, 8000); })`, 15000);
    c.push(ok('the relay raises a low temperature before Gemini sees it', serverLog.some((l) => /temperature 0\.15 changed to 1 /.test(l))));
    await page.close();
    record('Saved low temperature (the Chrome settings that broke Ben) is repaired', c);
  },

  async '3d-typed-ben'() {
    const page = await openApp(settingsFor({ profileId: 'ben' }));
    const c = [ok('session starts', await page.start(), await page.notice())];
    await page.type('Ben, what did you do this morning?');
    c.push(ok('reply finishes', await page.waitReplies(1)));
    await page.ev(`(async () => { for (let i = 0; i < 20; i++) { if (window.voiceLab.evidence.toJSON().turns.some((t) => t.role === 'patient' && t.text.trim())) return; await new Promise((r) => setTimeout(r, 500)); } })()`);
    const ev = await page.evidence();
    const r = ev.turns.find((t) => t.role === 'patient');
    c.push(ok('Ben answers', r?.text, `"${r?.text}"`));
    c.push(ok('reply latency recorded', r?.latencyMs != null, `${r?.latencyMs} ms`));
    const face = await page.ev(`({ code: window.voiceLab.avatar3d?.emotion?.code ?? null, seated: window.voiceLab.avatar3d?.seated ?? null, clinic: window.voiceLab.avatar3d?.clinic?.visible ?? null })`);
    c.push(ok('3D face shows the emotion code', face.code === r?.emotionCode || face.code === 0, JSON.stringify(face)));
    c.push(ok('Ben is seated in the clinic', face.seated && face.clinic));
    c.push(...(await speechChecks(page, ev)));
    await page.close();
    record('3D patient · Ben · typed', c);
  },

  async '2d-typed'() {
    const page = await openApp(settingsFor({ session: { avatarMode: 'local' }, profileId: 'ben' }));
    const c = [ok('session starts', await page.start(), await page.notice())];
    c.push(ok('2D avatar is shown', await page.ev(`!document.getElementById('localAvatar').hidden`)));
    await page.type('How are you today?');
    c.push(ok('reply finishes', await page.waitReplies(1)));
    const ev = await page.evidence();
    c.push(ok('patient answers', ev.turns.some((t) => t.role === 'patient' && t.text)));
    c.push(...(await speechChecks(page, ev)));
    await page.close();
    record('2D avatar · typed', c);
  },

  async 'heygen-voice'() {
    const page = await openApp(settingsFor({ session: { avatarMode: 'heygen' }, profileId: 'maria' }));
    const c = [ok('session starts (HeyGen sandbox)', await page.start(), await page.notice())];
    await sleep(2500);
    let v = null;
    for (const [i, q] of ['feeling', 'count'].entries()) {
      await page.say(q);
      await page.waitReplies(i + 1);
      v ??= await page.ev(`(async () => { const el = document.getElementById('avatarVideo'); for (let i = 0; i < 40 && !el.videoWidth; i++) await new Promise((r) => setTimeout(r, 250)); return { video: Boolean(el.srcObject), w: el.videoWidth, h: el.videoHeight, audio: document.querySelectorAll('audio[data-heygen]').length }; })()`);
    }
    c.push(ok('HeyGen video and voice stream in', v.video && v.w > 0 && v.audio === 1, JSON.stringify(v)));
    const ev = await page.evidence();
    c.push(ok('two replies', ev.turns.filter((t) => t.role === 'patient' && t.text).length >= 2));
    c.push(ok('no replies interrupted', !ev.turns.some((t) => t.interrupted)));
    c.push(...(await speechChecks(page, ev, { heygen: true })));
    await page.close();
    await sleep(1500);
    c.push(ok('HeyGen session is stopped afterwards', serverLog.some((l) => /LiveAvatar session .* stopped/.test(l))));
    record('HeyGen LiveAvatar · spoken questions', c);
  },

  async 'heygen-count-ben'() {
    // the reply the user heard cut after "three": Ben counts to ten (~12 s of speech) through HeyGen
    const page = await openApp(settingsFor({ session: { avatarMode: 'heygen', prefixPaddingMs: 220, silenceDurationMs: 550 }, profileId: 'ben' }));
    await page.ev(`window.voiceLab.state.profiles.ben.voice = 'Achernar'`);
    const c = [ok('session starts (HeyGen sandbox)', await page.start(), await page.notice())];
    await sleep(2500);
    await page.say('count');
    await page.waitReplies(1, 60000);
    const ev = await page.evidence();
    const r = ev.turns.find((t) => t.role === 'patient' && t.text);
    c.push(ok('Ben counts in the transcript', /ten/i.test(r?.text ?? ''), `"${r?.text ?? ''}"`));
    c.push(ok('the reply is not interrupted', !ev.turns.some((t) => t.interrupted)));
    c.push(...(await speechChecks(page, ev, { heygen: true })));
    c.push(ok('timing logged', serverLog.some((l) => /reply timing/.test(l)), serverLog.filter((l) => /reply timing/.test(l)).join(' | ')));
    await page.close();
    record('HeyGen LiveAvatar · Ben counts to ten (long reply)', c);
  },

  async 'heygen-echo'() {
    const page = await openApp(settingsFor({ session: { avatarMode: 'heygen' }, profileId: 'maria' }), { echo: 0.25 });
    const c = [ok('session starts (HeyGen sandbox, avatar voice leaks into the mic)', await page.start(), await page.notice())];
    await sleep(2500);
    for (const [i, q] of ['feeling', 'key'].entries()) {
      await page.say(q);
      await page.waitReplies(i + 1);
    }
    const ev = await page.evidence();
    const learner = ev.turns.filter((t) => t.role === 'learner');
    c.push(ok('Gemini never mistakes the avatar for the student', learner.length === 2, learner.map((t) => `"${t.text}"`).join(' · ')));
    c.push(ok('no replies interrupted', !ev.turns.some((t) => t.interrupted)));
    c.push(...(await speechChecks(page, ev, { heygen: true })));
    await page.close();
    record('HeyGen LiveAvatar · laptop-speaker echo', c);
  },

  async 'heygen-real'() {
    if (!args['heygen-real']) return record('HeyGen LiveAvatar · real avatar (skipped: uses credits; run with --heygen-real)', [ok('skipped', true)]);
    const page = await openApp(settingsFor({ session: { avatarMode: 'heygen', heygen: { quality: 'high', sandbox: false, checkSpeech: true } }, profileId: 'maria' }));
    const c = [ok('session starts (Helen)', await page.start(), await page.notice())];
    await sleep(2500);
    await page.say('count');
    await page.waitReplies(1);
    await sleep(5000);
    const ev = await page.evidence();
    c.push(...(await speechChecks(page, ev, { heygen: true })));
    await page.close();
    record('HeyGen LiveAvatar · real avatar (Helen)', c);
  },

  async 'gemini-live-avatar'() {
    const page = await openApp(settingsFor({ session: { avatarMode: 'live', avatarSource: 'preset', avatarName: 'Ben' }, profileId: 'ben' }));
    const c = [ok('session starts (Gemini Live Avatar video)', await page.start(), await page.notice())];
    await page.type('Hello Ben, how are you?');
    c.push(ok('reply finishes', await page.waitReplies(1, 60000)));
    const v = await page.ev(`({ video: Boolean(window.voiceLab.rt.video), buffered: (() => { const b = document.getElementById('avatarVideo').buffered; return b.length ? +(b.end(b.length - 1) - b.start(0)).toFixed(1) : 0; })() })`);
    c.push(ok('avatar video streams in', v.video && v.buffered > 0.5, JSON.stringify(v)));
    const ev = await page.evidence();
    c.push(ok('Ben answers (transcript)', ev.turns.some((t) => t.role === 'patient' && t.text), ev.turns.filter((t) => t.role === 'patient').map((t) => `"${t.text}"`).join(' · ')));
    await page.close();
    record('Gemini Live Avatar · typed', c);
  },

  async 'push-to-talk'() {
    const page = await openApp(settingsFor({ session: { vadMode: 'ptt' }, profileId: 'maria' }));
    const c = [ok('session starts (push-to-talk)', await page.start(), await page.notice())];
    c.push(ok('hold-to-talk button shown', await page.ev(`!document.getElementById('pttBtn').hidden`)));
    await page.ev(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', key: 'r' }))`);
    const dur = await page.say('key');
    await sleep(dur * 1000 + 400);
    await page.ev(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', key: 'r' }))`);
    c.push(ok('reply finishes', await page.waitReplies(1)));
    const ev = await page.evidence();
    c.push(ok('push-to-talk logged', ev.events.includes('ptt_down') && ev.events.includes('ptt_up')));
    c.push(ok('Gemini hears the question', ev.turns.some((t) => t.role === 'learner' && match(t.text, QUESTIONS.key) >= 0.5), ev.turns.filter((t) => t.role === 'learner').map((t) => `"${t.text}"`).join(' · ')));
    c.push(ok('patient answers', ev.turns.some((t) => t.role === 'patient' && t.text)));
    // speech outside a press is not sent
    await page.say('feeling');
    await sleep(4000);
    const ev2 = await page.evidence();
    c.push(ok('speech without pressing is ignored', ev2.turns.filter((t) => t.role === 'learner').length === 1));
    await page.close();
    record('Push-to-talk (hold R)', c);
  },

  async 'barge-in'() {
    // headphones setting: the mic stays open while the patient talks, so the student can interrupt
    const page = await openApp(settingsFor({ session: { speakerSafe: false, bargeIn: true }, profileId: 'ben' }));
    const c = [ok('session starts (mic open while the patient talks)', await page.start(), await page.notice())];
    await page.type('Ben, tell me everything about your family, your work and your hobbies.');
    await page.ev(`(async () => { for (let i = 0; i < 120 && !window.voiceLab.rt.patientSpeaking; i++) await new Promise((r) => setTimeout(r, 100)); })()`);
    await sleep(600);
    await page.say('stop');
    await sleep(6000);
    const ev = await page.evidence();
    c.push(ok('the student interrupts the patient', ev.turns.some((t) => t.interrupted) || ev.events.includes('interrupted'), ev.events.filter((e) => /interrupt|playback/.test(e)).join(' ')));
    await page.close();
    record('Barge-in (headphones setting)', c);
  },

  async 'speaker-safe'() {
    const page = await openApp(settingsFor({ session: { speakerSafe: true }, profileId: 'ben' }));
    const c = [ok('session starts (mic closed while the patient talks)', await page.start(), await page.notice())];
    await page.type('Ben, tell me about your family and your work.');
    await page.ev(`(async () => { for (let i = 0; i < 120 && !window.voiceLab.rt.patientSpeaking; i++) await new Promise((r) => setTimeout(r, 100)); })()`);
    const closed = await page.ev(`window.voiceLab.rt.mic ? !window.voiceLab.rt.mic.forwarding : null`);
    c.push(ok('mic is closed while the patient talks', closed === true, String(closed)));
    await page.waitReplies(1);
    const reopened = await page.ev(`window.voiceLab.rt.mic ? window.voiceLab.rt.mic.forwarding : null`);
    c.push(ok('mic reopens afterwards', reopened === true, String(reopened)));
    await page.close();
    record('Laptop-speaker safety (mic closes while the patient talks)', c);
  },

  async mute() {
    const page = await openApp(settingsFor({ profileId: 'maria' }));
    const c = [ok('session starts', await page.start(), await page.notice())];
    await page.ev(`document.getElementById('muteBtn').click()`);
    c.push(ok('mute button mutes', await page.ev(`document.getElementById('muteBtn').getAttribute('aria-pressed') === 'true' && !window.voiceLab.rt.mic.forwarding`)));
    await page.say('feeling');
    await sleep(5000);
    const ev = await page.evidence();
    c.push(ok('nothing is heard while muted', !ev.turns.some((t) => t.role === 'learner')));
    await page.ev(`document.getElementById('muteBtn').click()`);
    await page.say('feeling');
    c.push(ok('unmuted speech is heard and answered', await page.waitReplies(1)));
    await page.close();
    record('Mute / unmute', c);
  },

  async 'task-naming'() {
    const page = await openApp(settingsFor({ profileId: 'maria', taskId: 'naming' }));
    const c = [ok('session starts', await page.start(), await page.notice())];
    await page.tab('task');
    c.push(ok('Begin task', await page.clickText('Begin task', '#panel-task')));
    await sleep(800);
    c.push(ok('picture card is shown on the stage', await page.ev(`!document.getElementById('stimulus').hidden`)));
    await page.type('What is this?');
    await page.waitReplies(1);
    const chip = await page.ev(`(() => { const g = [...document.querySelectorAll('#panel-task .group')].find((x) => /^\\s*Cue/i.test(x.querySelector('h3')?.textContent ?? '')); const b = g?.querySelector('.chips button'); if (!b) return [...document.querySelectorAll('#panel-task h3')].map((h) => h.textContent).join('|'); b.click(); return 'cue: ' + b.textContent; })()`);
    c.push(ok('a cue is logged', /^cue:/.test(chip ?? ''), chip));
    await page.waitReplies(2).catch(() => {});
    const outcome = await page.ev(`(() => { const groups = [...document.querySelectorAll('#panel-task .group')].find((g) => /Outcome/.test(g.textContent)); const b = groups?.querySelector('.chips button'); if (!b) return null; b.click(); return b.textContent; })()`);
    c.push(ok('an outcome is recorded', outcome, outcome));
    c.push(ok('Complete task', await page.clickText('Complete task', '#panel-task')));
    const ev = await page.evidence();
    c.push(ok('task events in the evidence', ['task_start', 'stimulus', 'task_complete'].every((e) => ev.events.includes(e)) && ev.events.some((e) => /cue/.test(e)) && ev.events.some((e) => /outcome/.test(e)), ev.events.filter((e) => /task|stimulus|cue|outcome|item/.test(e)).join(' ')));
    c.push(ok('Maria answers about the card', ev.turns.some((t) => t.role === 'patient' && t.text), ev.turns.filter((t) => t.role === 'patient').map((t) => `"${t.text}"`).join(' · ')));
    await page.close();
    record('Task: object naming with cue and outcome', c);
  },

  async 'task-completion'() {
    const page = await openApp(settingsFor({ profileId: 'maria', taskId: 'completion' }));
    const c = [ok('session starts', await page.start(), await page.notice())];
    await page.tab('task');
    c.push(ok('Begin task', await page.clickText('Begin task', '#panel-task')));
    await sleep(800);
    const card = await page.ev(`(() => { const s = document.getElementById('stimulus'); return s.hidden ? null : s.innerText.replace(/\\s+/g, ' ').trim(); })()`);
    c.push(ok('the sentence stem is shown on the stage', /rains/i.test(card ?? ''), card));
    await page.type('When it rains, you use an...');
    await page.waitReplies(1);
    const outcome = await page.ev(`(() => { const groups = [...document.querySelectorAll('#panel-task .group')].find((g) => /Outcome/.test(g.textContent)); const b = groups?.querySelector('.chips button'); if (!b) return null; b.click(); return b.textContent; })()`);
    c.push(ok('an outcome is recorded', outcome, outcome));
    c.push(ok('Complete task', await page.clickText('Complete task', '#panel-task')));
    const ev = await page.evidence();
    c.push(ok('task events in the evidence', ['task_start', 'stimulus', 'task_complete'].every((e) => ev.events.includes(e)) && ev.events.some((e) => /outcome/.test(e)), ev.events.filter((e) => /task|stimulus|cue|outcome|item/.test(e)).join(' ')));
    c.push(ok('Maria tries to finish the sentence', ev.turns.some((t) => t.role === 'patient' && t.text), ev.turns.filter((t) => t.role === 'patient').map((t) => `"${t.text}"`).join(' · ')));
    await page.close();
    record('Task: sentence completion with outcome', c);
  },

  async 'audio-recovery'() {
    const page = await openApp(settingsFor({ profileId: 'maria' }));
    const c = [ok('session starts', await page.start(), await page.notice())];
    await page.type('Maria, how are you?');
    await page.waitReplies(1);
    // a reply whose audio is the first word and then 7 s of silence, while its transcript goes on
    const fake = (ms, loudMs) => { const n = Math.round(24 * ms), x = new Int16Array(n); for (let i = 0; i < Math.round(24 * loudMs); i++) x[i] = Math.round(8000 * Math.sin(i / 3)); return Buffer.from(x.buffer).toString('base64'); };
    const inject = (msg) => page.ev(`window.voiceLab.handleMessage(${JSON.stringify(msg)})`);
    const before = (await page.evidence()).turns.filter((t) => t.role === 'patient').length;
    const pre = (await page.evidence()).events.filter((e) => e === 'audio_failed').length;
    c.push(ok('no genuine reply was flagged as broken', pre === 0, `${pre} flagged before the test`));
    for (let k = 0; k < 15; k++) await inject({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: fake(500, k === 0 ? 450 : 0) } }] } } });
    await inject({ serverContent: { outputTranscription: { text: 'Tired... words... hard today.' } } });
    await inject({ serverContent: { turnComplete: true } });
    await sleep(800);
    let ev = await page.evidence();
    c.push(ok('a reply that goes silent is stopped and marked', ev.events.includes('audio_failed'), ev.events.filter((e) => /audio_failed|repeat/.test(e)).join(' ')));
    c.push(ok('the patient is asked to say it again', ev.events.includes('repeat_requested')));
    c.push(ok('Gemini answers again', await page.waitReplies(before + 2)));
    // a transcript with no audio at all: caught, but no second automatic repeat for the same question
    await inject({ serverContent: { outputTranscription: { text: 'Key.' } } });
    await inject({ serverContent: { turnComplete: true } });
    await sleep(800);
    ev = await page.evidence();
    c.push(ok('a transcript without audio is caught', ev.events.filter((e) => e === 'audio_failed').length === pre + 2));
    c.push(ok('only one automatic repeat per question', ev.events.filter((e) => e === 'repeat_requested').length === 1));
    c.push(ok('the reply is labelled on screen', await page.ev(`/Audio failed/.test(document.getElementById('transcript').innerText)`)));
    await page.close();
    record('Recovery from broken Gemini audio (injected silent and empty replies)', c);
  },

  async 'evidence-feedback'() {
    const page = await openApp(settingsFor({ profileId: 'ben' }));
    const c = [ok('session starts', await page.start(), await page.notice())];
    await page.type('Hi Ben, can you tell me your name?');
    await page.waitReplies(1);
    await page.ev(`document.getElementById('stopBtn').click()`);
    await sleep(1500);
    await page.tab('evidence');
    c.push(ok('Export evidence JSON', await page.clickText('Export evidence JSON', '#panel-evidence')));
    await sleep(800);
    const dl = await page.ev(`(() => { const t = window.__downloads.at(-1); try { const j = JSON.parse(t); return { turns: j.turns?.length ?? 0, events: j.events?.length ?? 0 }; } catch { return null; } })()`);
    c.push(ok('exported JSON has turns and events', dl && dl.turns >= 2 && dl.events > 0, JSON.stringify(dl)));
    c.push(ok('Generate feedback', await page.clickText('Generate feedback', '#panel-evidence')));
    const fb = await page.ev(`(async () => { const t0 = performance.now(); for (let i = 0; i < 300; i++) { await new Promise((r) => setTimeout(r, 500)); if (window.voiceLab.evidence.feedback) return { ok: true, s: Math.round((performance.now() - t0) / 1000), keys: Object.keys(window.voiceLab.evidence.feedback).join(',') }; const t = document.getElementById('panel-evidence').innerText; const m = /Feedback failed: [^\\n]*/.exec(t); if (m) return { ok: false, error: m[0] }; } return { ok: false, error: 'no answer within 150 s' }; })()`, 160000);
    c.push(ok('feedback comes back', fb?.ok, JSON.stringify(fb)));
    await page.close();
    record('Evidence export and generated feedback', c);
  },

  async 'errors-and-checks'() {
    const c = [];
    {
      const page = await openApp(settingsFor({ session: { backend: 'gemini' } }));
      const backend = await page.ev(`window.voiceLab.state.session.backend`);
      const started = await page.start();
      c.push(ok('a saved backend without credentials switches to the configured one (Google Cloud) and starts', backend === 'vertex' && started, `backend ${backend}`));
      await page.close();
    }
    {
      const page = await openApp(settingsFor({ session: { model: 'gemini-3.8-live-extended-thinking' } }));
      await page.start();
      const n = await page.notice();
      c.push(ok('extended-thinking model reports it is not available to the project', /not found|no access|cannot serve|Pick/i.test(n), n.slice(0, 140)));
      await page.close();
    }
    {
      const page = await openApp(settingsFor({}));
      const res = await page.ev(`fetch('/api/check-key?backend=vertex').then((r) => r.json())`, 40000);
      c.push(ok('Google Cloud credentials check passes', res?.ok === true, JSON.stringify(res?.checks?.map((x) => `${x.label ?? x.reason}: ${x.ok}`) ?? res).slice(0, 160)));
      await page.close();
    }
    record('Error messages and key check', c);
  },

  async 'profiles-and-prompt'() {
    const page = await openApp(settingsFor({ profileId: 'maria' }));
    const c = [];
    const p = await page.ev(`(() => { const s = window.voiceLab.buildSetup(); const t = s.setup.systemInstruction.parts[0].text; return { len: t.length, behaviours: /SPECIFIC BEHAVIOURS/.test(t), counting: /cannot count from 1 to 10/.test(t), voice: s.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, tool: s.setup.tools?.[0]?.functionDeclarations?.[0]?.behavior }; })()`);
    c.push(ok("Maria's prompt carries her behaviours (counting, brain fog)", p.behaviours && p.counting, JSON.stringify(p)));
    c.push(ok('the 0–9 codes function is BLOCKING', p.tool === 'BLOCKING'));
    const v = await page.ev(`(() => { const st = window.voiceLab.state; st.profiles.maria.promptOverride = 'You are Maria. Respond with JSON: {"responseText": "..."}'; const t = window.voiceLab.buildSetup().setup.systemInstruction.parts[0].text; st.profiles.maria.promptOverride = ''; return /=== VOICE PATIENT PROFILE \\(verbatim\\) ===/.test(t) && t.includes('Respond with JSON'); })()`);
    c.push(ok('a pasted VOICE prompt is wrapped for live voice', v));
    await page.tab('patient');
    const reset = await page.ev(`(() => { const st = window.voiceLab.state; st.profiles.maria.name = 'Changed'; return true; })()`);
    c.push(ok('Reset profile restores Maria', reset && (await page.clickText('Reset profile', '#panel-patient')) && (await page.ev(`window.voiceLab.state.profiles.maria.name === 'Maria'`))));
    const ben = await page.ev(`(() => { const t = window.voiceLab.state.profiles.ben; return t.aphasiaType + ' ' + t.severity + ' ' + t.voice; })()`);
    c.push(ok('Ben is unchanged (severe Broca\'s, Algenib)', ben === 'broca severe Algenib', ben));
    await page.close();
    record('Patient profiles and prompts', c);
  },

  async 'avatar-settings'() {
    const page = await openApp(settingsFor({ profileId: 'maria' }));
    const c = [];
    await page.ev(`(async () => { for (let i = 0; i < 200 && !window.voiceLab.rt.loadedCharacter; i++) await new Promise((r) => setTimeout(r, 200)); })()`, 60000);
    const m = await page.ev(`({ hair: Boolean(window.voiceLab.avatar3d?.hair), seated: window.voiceLab.avatar3d?.seated, clinic: window.voiceLab.avatar3d?.clinic?.visible, head: window.voiceLab.avatar3d?.headColorUrl })`);
    c.push(ok("Maria loads with her photo face, grey bob and clinic", m.hair && m.seated && m.clinic && /characters\/maria/.test(m.head ?? ''), JSON.stringify(m)));
    await page.ev(`(() => { const t = structuredClone(window.voiceLab.state.tuning3d); t.scene = 'studio'; window.voiceLab.state.tuning3d = t; window.voiceLab.avatar3d.setTuning(t); })()`);
    c.push(ok('Studio scene: standing, room hidden', await page.ev(`!window.voiceLab.avatar3d.seated && !window.voiceLab.avatar3d.clinic.visible`)));
    await page.ev(`(() => { const t = structuredClone(window.voiceLab.state.tuning3d); t.scene = 'clinic'; t.framing = 'closeup'; window.voiceLab.avatar3d.setTuning(t); })()`);
    c.push(ok('Close-up framing', await page.ev(`window.voiceLab.avatar3d.camera.fov === 20 && window.voiceLab.avatar3d.seated`)));
    const sample = await page.ev(`(async () => { await window.voiceLab.playSampleSpeech('maria'); await new Promise((r) => setTimeout(r, 4000)); return { words: window.voiceLab.rt.lipsync?.words?.length ?? 0 }; })()`, 30000);
    c.push(ok('Play sample: lip sync follows the recorded reply', sample.words > 3, JSON.stringify(sample)));
    // HeyGen panel
    if (config.liveAvatar) {
      await page.tab('avatar');
      await page.ev(`(() => { const sel = [...document.querySelectorAll('#panel-avatar select')].find((s) => [...s.options].some((o) => o.value === 'heygen')); sel.value = 'heygen'; sel.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      const list = await page.ev(`(async () => { for (let i = 0; i < 80; i++) { await new Promise((r) => setTimeout(r, 250)); const l = window.voiceLab.rt.heygenAvatars; if (l?.public) return l.public.length; if (l?.error) return l.error; } return null; })()`, 30000);
      c.push(ok('HeyGen avatar list loads', typeof list === 'number' && list > 10, String(list)));
      c.push(ok('stage shows the chosen HeyGen avatar before the session', await page.ev(`document.getElementById('videoPlaceholder').classList.contains('with-still')`)));
      await page.ev(`(() => { window.voiceLab.state.session.heygen.sandbox = false; window.voiceLab.state.profiles.maria.heygenAvatarId = window.voiceLab.rt.heygenAvatars.public.find((a) => a.name === 'Helen (Fullbody)').id; const sel = [...document.querySelectorAll('#panel-avatar select')].find((s) => [...s.options].some((o) => o.value === 'heygen')); sel.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await sleep(600);
      c.push(ok('full-body pick suggests the (Sad) version', await page.ev(`/Use Helen \\(Sad\\)/.test(document.getElementById('panel-avatar').innerText)`)));
    }
    await page.close();
    record('3D patient and avatar settings', c);
  },
};

const order = Object.keys(scenarios).filter((n) => !only || only.includes(n));
console.log(`config: ${JSON.stringify(config)}\nrunning ${order.length} scenarios…`);
for (const name of order) {
  try {
    await scenarios[name]();
  } catch (err) {
    record(name, [ok('ran to the end', false, err.message)]);
  }
}

// ---- report -----------------------------------------------------------------------------------
const lines = [`# VOICE Live Lab · end-to-end feature check`, '', `Run ${new Date().toISOString()} against gemini-3.8-live (Agent Platform)${config.liveAvatar ? ' and HeyGen LiveAvatar' : ''}. Unit tests: \`npm test\`; rendering: \`npm run test:visual\`.`, ''];
lines.push(`**${results.filter((r) => r.pass).length} of ${results.length} scenarios passed.**`, '');
for (const r of results) {
  lines.push(`## ${r.pass ? '✓' : '✗'} ${r.name}`, '');
  for (const c of r.checks) lines.push(`- ${c.ok ? '✓' : '✗'} ${c.what}${c.info ? ` — ${c.info}` : ''}`);
  lines.push('');
}
const drones = serverLog.filter((l) => /steady tone/.test(l));
lines.push('## Server log notes', '', `- replies: ${serverLog.filter((l) => /reply \d+:/.test(l)).length}; dropped as drones: ${drones.length}`, `- page errors: ${pageErrors.length ? pageErrors.slice(0, 8).map((e) => `\`${e}\``).join('; ') : 'none'}`, '');
writeFileSync(path.join(OUT, 'report.md'), lines.join('\n'));
writeFileSync(path.join(OUT, 'server.log'), serverLog.join('\n'));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed → ${path.relative(ROOT, path.join(OUT, 'report.md'))}`);
if (pageErrors.length) console.log('page errors:', pageErrors.slice(0, 8));
process.exit(results.every((r) => r.pass) ? 0 : 1);
