// The Vidu S2-Avatar Component Edition bridge, against a local mock of Vidu's HTTP and websocket API:
// session creation, conn_init with NOT_READY retries, Gemini audio → 100 ms PCM frames, transcripts and
// codes as text signals, estimated speaking events, barge-in and hangup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { ViduBridge, codesToInstruction } from '../../vidu.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const speech = (ms) => {
  const n = Math.round((24000 * ms) / 1000), x = new Int16Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.floor(i / 2400) % 2 ? 0 : Math.round(8000 * Math.sin((2 * Math.PI * 150 * i) / 24000));
  return { inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from(x.buffer).toString('base64') } };
};

async function mockVidu({ notReadyTimes = 1, refuseReconnect = false } = {}) {
  const got = { create: null, auth: null, wsAuth: null, signals: [], audio: [], initCount: 0 };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    if (req.method === 'POST' && req.url === '/live/s_avatar/component') {
      got.create = JSON.parse(body);
      got.auth = req.headers.authorization;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ live: { id: '1234567890123456789', status: 'waiting', trace_id: 't1' }, client_secret: 'v1.x', managed_rtc: { provider: 'artc', app_id: 'app', channel_id: 'ch', user_id: 'viewer', token: 'dG9rZW4=', token_expire_at: '1999999999' } }));
    }
    if (req.method === 'GET' && req.url.startsWith('/live/v1/lives/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ live: { id: '1234567890123456789', status: 'ended', billed_seconds: 12, credits_cost: 12 } }));
    }
    res.writeHead(404).end('{}');
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    got.wsUrl = req.url;
    got.wsAuth = req.headers.authorization;
    wss.handleUpgrade(req, socket, head, (ws) => {
      got.ws = ws;
      ws.on('message', (data, isBinary) => {
        if (isBinary) return got.audio.push(Buffer.from(data));
        const m = JSON.parse(data.toString());
        got.signals.push(m);
        if (m.type === 1) {
          got.initCount++;
          got.connections = (got.connections ?? new Set()).add(ws);
          const refused = refuseReconnect && got.connections.size > 1;
          const ok = got.initCount > notReadyTimes && !refused;
          ws.send(JSON.stringify({ type: 2, seq_id: m.seq_id + 1, payload: { conn_init_ack: { success: ok, error_code: ok ? '' : refused ? 'LIVE_ENDED' : 'NOT_READY' } } }));
        }
      });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  return { host, got, close: () => { for (const c of wss.clients) c.terminate(); wss.close(); server.closeAllConnections(); server.close(); } };
}

test('codes become a short motion instruction', () => {
  assert.equal(codesToInstruction(4, 6), 'sad face, eyes glistening, gaze lowered, shakes head no');
  assert.equal(codesToInstruction(0, 0), 'calm, neutral face');
  assert.equal(codesToInstruction(99, 99), '');
});

test('a session: create, conn_init retried until ready, then audio, transcripts and codes reach Vidu', async () => {
  const mock = await mockVidu({ notReadyTimes: 2 });
  const events = [];
  const b = new ViduBridge({ apiKey: 'vda_test', host: mock.host, startDelayMs: 100, startMs: 300, initRetryMs: 50 });
  b.attach((e) => events.push(e));
  const info = await b.start({ imageUri: 'data:image/jpeg;base64,AAAA', model: 'vidu-s2' });

  // creation: the image, a Vidu-managed Aliyun channel, the key in a header (never in a URL)
  assert.equal(mock.got.auth, 'Token vda_test');
  assert.deepEqual(mock.got.create, { model: 'vidu-s2', image_uri: 'data:image/jpeg;base64,AAAA', managed_rtc: { provider: 'artc' }, action: { enabled: true } });
  assert.deepEqual(info.rtc, { appId: 'app', channelId: 'ch', userId: 'viewer', token: 'dG9rZW4=', expiresAt: '1999999999' });
  assert.equal(info.sessionId, '1234567890123456789', 'the 19-digit live id stays a string');

  // Gemini answers before the character is ready: everything waits for conn_init_ack
  b.onModelMessage({ serverContent: { inputTranscription: { text: 'Can you pick up ' } } });
  b.onModelMessage({ serverContent: { inputTranscription: { text: 'the cup?' } } });
  b.onModelMessage({ toolCall: { functionCalls: [{ id: '1', name: 'set_patient_state', args: { emotionCode: 6, motionCode: 9 } }] } });
  for (let i = 0; i < 6; i++) b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(160)] } } }); // 0.96 s
  b.onModelMessage({ serverContent: { outputTranscription: { text: 'Cup... uh... c-cup.' } } });
  b.onModelMessage({ serverContent: { turnComplete: true } });

  for (let i = 0; i < 100 && !b.ready; i++) await sleep(20);
  assert.ok(b.ready, 'ready after the NOT_READY retries');
  assert.equal(mock.got.initCount, 3);
  assert.ok(!mock.got.wsUrl.includes('vda_'), 'no key in the websocket URL');
  assert.equal(mock.got.wsAuth, 'Token vda_test');
  await sleep(100);

  const texts = mock.got.signals.filter((m) => m.type === 9 || m.type === 10).map((m) => [m.type, m.payload.text_msg.content]);
  assert.deepEqual(texts, [
    [9, 'frustrated while searching for a word, brow furrowed, struggles to get a word out, mouth working'],
    [9, 'Can you pick up the cup?'],
    [10, 'Cup... uh... c-cup.'],
  ]);
  assert.ok(mock.got.signals.every((m) => m.live_id === '1234567890123456789'));
  const total = mock.got.audio.reduce((n, a) => n + a.length, 0);
  assert.equal(total, 24000 * 2 * 0.96, 'all the audio, nothing lost while waiting');
  assert.ok(mock.got.audio.every((a) => a.length <= 4800 && a.length % 2 === 0), 'frames of at most 100 ms, whole samples');

  // estimated speaking: starts ~startDelayMs after the first frame, ends after the audio's length
  await sleep(1300);
  assert.deepEqual(events.map((e) => e.type), ['session.connected', 'agent.speak_started', 'agent.speak_ended']);

  await b.stop();
  await sleep(50);
  assert.equal(mock.got.signals.at(-1).type, 5, 'hangup sent');
  mock.close();
});

test('barge-in sends audio_interrupted and ends the speaking state at once', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const events = [];
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, startDelayMs: 50 });
  b.attach((e) => events.push(e));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  for (let i = 0; i < 5; i++) b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(160)] } } });
  await sleep(120);
  b.onModelMessage({ serverContent: { interrupted: true } });
  await sleep(50);
  assert.ok(mock.got.signals.some((m) => m.type === 7), 'audio_interrupted sent');
  assert.deepEqual(events.map((e) => e.type), ['session.connected', 'agent.speak_started', 'agent.speak_interrupted']);
  // an interruption with nothing playing sends nothing
  const before = mock.got.signals.length;
  b.onModelMessage({ serverContent: { interrupted: true } });
  await sleep(30);
  assert.equal(mock.got.signals.length, before);
  await b.stop();
  mock.close();
});

test('sending the student\'s words and the codes can be switched off', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, sendStudentText: false, sendCodes: false });
  await b.start({ imageUri: 'data:image/png;base64,AAAA', actions: false });
  assert.deepEqual(mock.got.create.action, { enabled: false });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  b.onModelMessage({ serverContent: { inputTranscription: { text: 'hello' } } });
  b.onModelMessage({ toolCall: { functionCalls: [{ name: 'set_patient_state', args: { emotionCode: 4, motionCode: 0 } }] } });
  b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(400)] } } });
  b.onModelMessage({ serverContent: { turnComplete: true } });
  await sleep(50);
  assert.equal(mock.got.signals.filter((m) => m.type === 9).length, 0);
  await b.stop();
  mock.close();
});

test('a steady tone instead of speech is cut before more of it reaches Vidu', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const events = [];
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, startDelayMs: 0 });
  b.attach((e) => events.push(e));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  const n = 24000 * 3, x = new Int16Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.round(8000 * Math.sin((2 * Math.PI * 245 * i) / 24000));
  for (let off = 0; off < n; off += 3840) {
    b.onModelMessage({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from(x.subarray(off, off + 3840).buffer.slice(off * 2, (off + 3840) * 2)).toString('base64') } }] } } });
  }
  await sleep(50);
  assert.ok(events.some((e) => e.type === 'drone_cut'));
  const sentSec = mock.got.audio.reduce((s, a) => s + a.length, 0) / 48000;
  assert.ok(sentSec < 2.5, `only the start of the tone was sent (${sentSec.toFixed(2)} s of 3 s)`);
  await b.stop();
  mock.close();
});

test('a dropped control socket is reopened on the same session; the reply goes on', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const events = [];
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, startDelayMs: 50 });
  b.attach((e) => events.push(e.type));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(400)] } } });
  await sleep(30);
  const first = mock.got.ws;
  first.terminate(); // like a network drop: no close frame
  await sleep(20);
  b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(400)] } } }); // arrives while reconnecting
  b.onModelMessage({ serverContent: { turnComplete: true } });
  for (let i = 0; i < 200 && (!b.ready || mock.got.ws === first); i++) await sleep(10);
  await sleep(100);
  assert.notEqual(mock.got.ws, first, 'a new socket');
  assert.ok(b.ready, 'the character is back');
  assert.equal(mock.got.initCount, 2, 'conn_init sent again on the new socket');
  assert.ok(mock.got.wsUrl.includes('/live/v1/external-lives/1234567890123456789/stream'), 'same live session');
  assert.ok(events.includes('reconnected'));
  assert.ok(!events.includes('session.disconnected'), 'the page is not told the session ended');
  assert.equal(events.filter((e) => e === 'session.connected').length, 1);
  const total = mock.got.audio.reduce((n, a) => n + a.length, 0);
  assert.equal(total, 24000 * 2 * 0.8, 'the audio that arrived during the drop was sent after it');
  await b.stop();
  mock.close();
});

test('if Vidu will not take the session back, the page is told it ended', async () => {
  const mock = await mockVidu({ notReadyTimes: 0, refuseReconnect: true });
  const events = [];
  const b = new ViduBridge({ apiKey: 'k', host: mock.host });
  b.attach((e) => events.push(e.type));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  mock.got.ws.terminate();
  for (let i = 0; i < 300 && !events.includes('session.disconnected'); i++) await sleep(50);
  assert.ok(events.includes('session.disconnected'));
  assert.ok(!events.includes('reconnected'));
  await b.stop();
  mock.close();
});

test('a reply that starts with a long hiss is not cut but shortened; a hum is cut, and the whole cut reply is handed over to be saved', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const events = [];
  const cuts = [];
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, startDelayMs: 0, onCut: (c) => cuts.push(c) });
  b.attach((e) => events.push(e));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  const pcm = (x) => ({ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from(x.buffer).toString('base64') } });
  const send = (x) => { for (let off = 0; off < x.length; off += 3840) b.onModelMessage({ serverContent: { modelTurn: { parts: [pcm(x.slice(off, off + 3840))] } } }); };
  let s = 3;
  const noise = (sec) => Int16Array.from({ length: 24000 * sec }, () => Math.round(3000 * (((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1)));
  // 4 s of "sss..." then the word: the reply is not cut; the hiss is shortened to 1.2 s and the word kept
  send(noise(4));
  b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(800)] }, outputTranscription: { text: 'sss... six' } } });
  b.onModelMessage({ serverContent: { turnComplete: true } });
  await sleep(80);
  assert.ok(!events.some((e) => e.type === 'drone_cut'), 'the hiss was not cut');
  const sentS = mock.got.audio.reduce((n, a) => n + a.length, 0) / 48000;
  assert.ok(Math.abs(sentS - 2.0) < 0.05, `1.2 s of hiss + the 0.8 s word (${sentS} s)`);
  // a steady hum: cut, and saved whole once the reply ends
  const hum = Int16Array.from({ length: 24000 * 4 }, (_, i) => Math.round(8000 * Math.sin((2 * Math.PI * 245 * i) / 24000)));
  send(hum);
  b.onModelMessage({ serverContent: { outputTranscription: { text: 'One... two.' } } });
  b.onModelMessage({ serverContent: { turnComplete: true } });
  const cut = events.find((e) => e.type === 'drone_cut');
  assert.equal(cut?.sound, 'tone');
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0].kind, 'tone');
  assert.equal(cuts[0].pcm.length, 24000 * 2 * 4, 'the whole reply, including what was not sent');
  assert.ok(cuts[0].cutAtS > 2.4 && cuts[0].cutAtS < 2.9);
  assert.equal(cuts[0].transcript, 'One... two.');
  await b.stop();
  mock.close();
});

const TABLE = [
  { name: 'paper cup', description: 'a brown paper coffee cup', where: 'on the table to your left', crop: 'data:image/jpeg;base64,Y3Vw' },
  { name: 'pen', description: 'a black ballpoint pen', where: 'on the table in front of you', crop: 'data:image/jpeg;base64,cGVu' },
];

test('handle_object, reference mode: picking up sends Vidu a picture of that exact object; putting it down removes it; pointing is words only', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: TABLE, objectMode: 'reference' });
  await b.start({ imageUri: 'data:image/png;base64,AAAA', model: 'vidu-s2' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  const call = (object, action) => b.onModelMessage({ toolCall: { functionCalls: [{ id: 'x', name: 'handle_object', args: { object, action } }] } });
  call('paper cup', 'pick_up');
  call('phone', 'pick_up'); // not on the table: nothing is sent
  call('paper cup', 'put_down');
  call('pen', 'point_at');
  await sleep(80);
  const sent = mock.got.signals.filter((m) => m.type === 11 || m.type === 9);
  assert.equal(sent.length, 3);
  const pick = sent[0].payload.prompt_operation;
  assert.equal(sent[0].type, 11);
  assert.equal(pick.op_type, 'switch');
  assert.equal(pick.images.length, 1);
  assert.equal(pick.images[0].image_uri, TABLE[0].crop, 'the cut-out of that very cup');
  assert.equal(pick.images[0].kind, 'object');
  assert.match(pick.images[0].user_text, /picks up a brown paper coffee cup from the table to her left with her left hand/);
  assert.match(pick.images[0].user_text, /not a new one/);
  const drop = sent[1].payload.prompt_operation;
  assert.deepEqual(drop, { op_type: 'remove', images: [{ image_id: pick.images[0].image_id }] });
  assert.equal(sent[2].type, 9);
  assert.match(sent[2].payload.text_msg.content, /points with her left hand at a black ballpoint pen on the table in front of her\. She does not pick it up/);
  await b.stop();
  mock.close();
});

test('handle_object by default (and on vidu-s1, or the old words-only mode) is her own slow movement of the real object, in words', async () => {
  for (const [objectMode, model] of [[undefined, 'vidu-s2'], ['text', 'vidu-s2'], ['reference', 'vidu-s1']]) {
    const mock = await mockVidu({ notReadyTimes: 0 });
    const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: TABLE, objectMode, motionTimeScale: 0.01 });
    await b.start({ imageUri: 'data:image/png;base64,AAAA', model });
    for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
    b.onModelMessage({ toolCall: { functionCalls: [{ id: 'x', name: 'handle_object', args: { object: 'paper cup', action: 'pick_up' } }] } });
    await sleep(50);
    assert.ok(!mock.got.signals.some((m) => m.type === 11), `${objectMode}/${model}: no picture`);
    const t = mock.got.signals.find((m) => m.type === 9).payload.text_msg.content;
    assert.match(t, /reaches out to her left with her trembling left hand to a brown paper coffee cup on the table, to her left/, `${objectMode}/${model}`);
    assert.match(t, /she wraps her fingers around it\. Keeping her elbow on the table, she lifts it straight up off the table, only a few centimetres, keeping it right above the spot where it stood/);
    assert.match(t, /It is the same paper cup that was on the table\. Everything else on the table stays exactly where it is/);
    await b.stop();
    mock.close();
  }
});

test('motion mode: one hand action at a time; each pick-up sets the object back on its spot itself; codes wait while a hand action plays', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const events = [];
  // the queue and the hold on their own (the reset after each action has its own test below)
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: TABLE, motionTimeScale: 0.02, holdMs: 5000, resetAfterMs: 0 }); // 6.5 s → 130 ms
  b.attach((e) => events.push(e));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  const call = (object, action) => b.onModelMessage({ toolCall: { functionCalls: [{ id: 'x', name: 'handle_object', args: { object, action } }] } });
  call('paper cup', 'pick_up');
  call('pen', 'pick_up'); // in the same breath: the cup is put back (no movement of its own), then the pen comes up
  b.onModelMessage({ toolCall: { functionCalls: [{ id: 'y', name: 'set_patient_state', args: { emotionCode: 4, motionCode: 6 } }] } });
  await sleep(25);
  const texts = () => mock.got.signals.filter((m) => m.type === 9).map((m) => m.payload.text_msg.content);
  assert.equal(texts().length, 1, 'only the cup pick-up so far; the codes are held back');
  await sleep(500);
  // the cup, the pen, then the code that came while they played (the latest one, once nothing else is queued)
  assert.equal(texts().length, 3);
  assert.equal(texts()[2], 'sad face, eyes glistening, gaze lowered, shakes head no');
  assert.match(texts()[0], /brown paper coffee cup.*wraps her fingers around it.*keeping it right above the spot where it stood.*lowers it straight back down onto exactly the same spot it came from/);
  assert.match(texts()[1], /reaches forward with her trembling left hand to a black ballpoint pen on the table, in front of her.*between her thumb and first two fingers/);
  assert.deepEqual(events.filter((e) => e.type === 'object.motion').map((e) => `${e.action} ${e.object} ${e.seconds > 0 ? 'moves' : 'still'}`), ['pick_up paper cup moves', 'put_down paper cup still', 'pick_up pen moves']);
  // put_down of something she is not holding, or picking up what she already holds: nothing
  call('paper cup', 'put_down');
  call('pen', 'pick_up');
  await sleep(300);
  assert.equal(texts().length, 3);
  // after the hand action, codes go out again at once
  b.onModelMessage({ toolCall: { functionCalls: [{ id: 'z', name: 'set_patient_state', args: { emotionCode: 2, motionCode: 4 } }] } });
  await sleep(30);
  assert.equal(texts().length, 4);
  await b.stop();
  mock.close();
});

test('motion mode: once Vidu has ended the hold (the object is back on the table), a put-down sends no movement', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const events = [];
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: TABLE, motionTimeScale: 0.01, holdMs: 150, resetAfterMs: 0 });
  b.attach((e) => events.push(e));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  const call = (object, action) => b.onModelMessage({ toolCall: { functionCalls: [{ id: 'x', name: 'handle_object', args: { object, action } }] } });
  const texts = () => mock.got.signals.filter((m) => m.type === 9).map((m) => m.payload.text_msg.content);
  call('paper cup', 'pick_up');
  await sleep(300); // longer than the hold: Vidu has put the cup back itself
  call('paper cup', 'put_down');
  await sleep(100);
  assert.equal(texts().length, 1, 'only the pick-up: moving the cup again would make Vidu draw a second one');
  assert.deepEqual(events.filter((e) => e.type === 'object.motion').map((e) => `${e.action} ${e.seconds}`), ['pick_up 0.065', 'put_down 0']);
  // and she can pick it up again
  call('paper cup', 'pick_up');
  await sleep(100);
  assert.equal(texts().length, 2);
  assert.match(texts()[1], /lifts it straight up off the table, only a few centimetres/);
  await b.stop();
  mock.close();
});

test('motion mode: after each hand action she goes back to the starting pose before anything else (she froze holding a tissue on the bench)', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const events = [];
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: TABLE, motionTimeScale: 0.01 }); // reset 13 s → 130 ms
  b.attach((e) => events.push(e));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  const call = (object, action) => b.onModelMessage({ toolCall: { functionCalls: [{ id: 'x', name: 'handle_object', args: { object, action } }] } });
  const sent = () => mock.got.signals.filter((m) => m.type === 9 || m.type === 15).map((m) => (m.type === 15 ? 'reset' : /pen/.test(m.payload.text_msg.content) ? 'pen' : /cup/.test(m.payload.text_msg.content) ? 'cup' : 'code'));
  call('paper cup', 'pick_up');
  call('pen', 'pick_up'); // waits for the cup's movement and the reset after it
  b.onModelMessage({ toolCall: { functionCalls: [{ id: 'y', name: 'set_patient_state', args: { emotionCode: 4, motionCode: 6 } }] } });
  await sleep(80);
  assert.deepEqual(sent(), ['cup'], 'before the reset: only the cup');
  for (let i = 0; i < 60 && sent().filter((x) => x === 'reset').length < 2; i++) await sleep(20);
  await sleep(20);
  // the code that came during the hand actions waits, and goes out once the last reset is done (not after the
  // cup's reset: the pen was queued), so her face shows it rather than the starting picture's
  assert.deepEqual(sent(), ['cup', 'reset', 'pen', 'reset', 'code'], 'each action is followed by the reset; the held code comes last');
  assert.equal(mock.got.signals.filter((m) => m.type === 9).at(-1).payload.text_msg.content, 'sad face, eyes glistening, gaze lowered, shakes head no');
  assert.equal(b.held, null, 'the pen is back on its spot');
  assert.deepEqual(events.filter((e) => e.type === 'object.reset').map((e) => e.object), ['paper cup', 'pen']);
  await b.stop();
  mock.close();
});

test('motion mode: the staged reach is three motion texts a few seconds apart; the motion style goes out once at the start', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: TABLE, stagedMotion: true, motionTimeScale: 0.02, style: 'Her movements are slow.' });
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  b.onModelMessage({ toolCall: { functionCalls: [{ id: 'x', name: 'handle_object', args: { object: 'paper cup', action: 'pick_up' } }] } });
  await sleep(20);
  const at = () => mock.got.signals.filter((m) => m.type === 9).map((m) => m.payload.text_msg.content);
  assert.equal(at().length, 1);
  assert.match(at()[0], /stops halfway for a moment, unsure/);
  await sleep(160);
  assert.equal(at().length, 3);
  assert.match(at()[1], /fingers slowly take hold of the paper cup: she wraps her fingers around it/);
  assert.match(at()[2], /lifts the paper cup straight up off the table, only a few centimetres, keeping it right above the spot where it stood/);
  const style = mock.got.signals.filter((m) => m.type === 97);
  assert.equal(style.length, 1);
  assert.deepEqual(style[0].payload, { session_update: { action_description: 'Her movements are slow.' } });
  await b.stop();
  mock.close();
});

test('each object is handled its own way: the pen on her weak side is reached across her body, pinched and lifted off the clipboard', async () => {
  const { objectMotion } = await import('../../vidu.js');
  // the pen on Maria's table: on her right (her weak side), lying on the clipboard
  const pen = { name: 'black pen', description: 'a black ballpoint pen', where: 'to her right, in the middle of the table, lying on the clipboard', side: 'right', on: 'the clipboard' };
  const t = objectMotion('pick_up', pen)[0][1];
  assert.match(t, /leans a little toward her right and reaches across her body with her trembling left hand, her weak right arm staying still on the table/);
  assert.match(t, /picks it up between her thumb and first two fingers/);
  assert.match(t, /lifts it straight up off the clipboard, only a few centimetres, keeping it right above the spot where it stood/);
  assert.match(t, /It is the same black pen that was lying on the clipboard; the clipboard stays where it is, now without it/);
  assert.doesNotMatch(t, /off the table/);
  assert.match(t, /lowers it straight back down onto exactly the same spot it came from, on the clipboard, lets go and rests her hand/);
  const back = objectMotion('put_down', pen)[0][1];
  assert.match(back, /reaches back across her body and sets the black pen in her trembling left hand back down on the clipboard/);
  // the far end of her weak side: she leans far over (a small lean did not reach it), and does not drag it closer
  // (an object moved to a new place made Vidu redraw the original on its old spot)
  const far = objectMotion('take_one', { name: 'tissue box', description: 'a box of tissues', side: 'far right' })[0][1];
  assert.match(far, /leans far over toward her right, stretching her trembling left arm all the way across her body/);
  assert.doesNotMatch(far, /drag/);
  // a clipboard is gripped by its edge; a bottle has the hand wrapped round it; a stethoscope is lifted by its tubing
  assert.match(objectMotion('pick_up', { name: 'clipboard', description: 'a brown clipboard', side: 'right' })[0][1], /slides her fingers under its edge/);
  assert.match(objectMotion('pick_up', { name: 'hand sanitizer', description: 'a clear pump bottle', side: 'far left' })[0][1], /reaches out to her left .* wraps her hand around the bottle/);
  assert.match(objectMotion('pick_up', { name: 'stethoscope', description: 'a black stethoscope', side: 'left' })[0][1], /takes hold of its tubing/);
  // something under another thing slides out and back under, rather than going straight up through it
  const brochure = objectMotion('pick_up', { name: 'brochure', description: 'a pamphlet', side: 'far left', under: 'the folder' })[0][1];
  assert.match(brochure, /slides it slowly out from under the folder, which stays where it is, then lifts it only a few centimetres/);
  assert.match(brochure, /slides it back under the folder, onto exactly the same spot it came from/);
  assert.doesNotMatch(brochure, /straight up/);
});

test('take_one: a tissue out of the tissue box, a pen out of the pen holder; the container stays where it is', async () => {
  const { objectMotion } = await import('../../vidu.js');
  const { objectHandling, OBJECT_ACTIONS, objectTool } = await import('../../public/js/profiles.js');
  assert.ok(OBJECT_ACTIONS.includes('take_one'));
  assert.match(objectTool([{ name: 'tissue box' }]).parameters.properties.action.description, /take_one: take one item out of a container/);
  assert.equal(objectHandling({ name: 'tissue box', description: 'a brown cardboard box with white tissues' }).contains, 'tissue');
  assert.equal(objectHandling({ name: 'pen holder', description: 'a dark mesh cup containing pens' }).contains, 'pen');
  assert.equal(objectHandling({ name: 'pen', description: 'a black ballpoint pen' }).contains, undefined, 'a pen is not a pen holder');
  assert.match(objectHandling({ name: 'paper cup', description: 'a paper cup' }).grasp, /wraps her fingers around it/, 'a paper cup is a cup, not paper');
  const t = objectMotion('take_one', { name: 'tissue box', description: 'a cardboard box of tissues', side: 'far right', where: 'far to her right' })[0][1];
  assert.match(t, /stretching her trembling left arm all the way across her body, her weak right arm staying still on the table, to the tissue box/);
  // the tissue sticking up out of the box, the next one showing in its place: a tissue Vidu redraws there is right
  assert.match(t, /pinch the tissue sticking up out of the top of the tissue box and pull it up and out, the next tissue showing at the top in its place, and she holds the tissue a little above the table/);
  assert.match(t, /The tissue box itself stays on the table, on its own spot/);
  const pens = objectMotion('take_one', { name: 'pen holder', description: 'a mesh cup of pens', side: 'left' })[0][1];
  assert.match(pens, /pull one pen up and out of the pen holder, the others staying in it/);
  assert.doesNotMatch(pens, /drag/);
});

test('the table prompt lists what the containers hold and asks for take_one for a tissue or a pen from the holder', async () => {
  const { buildSystemPrompt, DEFAULT_PROFILES } = await import('../../public/js/profiles.js');
  const prompt = buildSystemPrompt(DEFAULT_PROFILES.maria, { scene: [
    { name: 'tissue box', description: 'a cardboard box of tissues', where: 'on the table far to your right' },
    { name: 'paper cup', description: 'a brown paper cup', where: 'on the table to your left' },
  ] });
  assert.match(prompt, /- tissue box: a cardboard box of tissues, on the table far to your right \(it has tissues in it: you can take one out\)/);
  assert.match(prompt, /- paper cup: a brown paper cup, on the table to your left\n/);
  assert.match(prompt, /If they ask for a tissue \(a napkin, a kleenex\) or for one pen from a pen holder, take one out of that container \(handle_object, take_one\)/);
});

test('the tired voice reaches Vidu: the reply it is sent is ~7% longer (slower, lower) than what Gemini said', async () => {
  for (const [tiredVoice, ratio] of [[0, 1], [1, 1 / 0.93]]) {
    const mock = await mockVidu({ notReadyTimes: 0 });
    const b = new ViduBridge({ apiKey: 'k', host: mock.host, tiredVoice });
    await b.start({ imageUri: 'data:image/png;base64,AAAA' });
    for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
    b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(1000)] } } });
    b.onModelMessage({ serverContent: { turnComplete: true } });
    await sleep(150);
    const sent = mock.got.audio.reduce((n, a) => n + a.length, 0) / 2 / 24000;
    assert.ok(Math.abs(sent - ratio) < 0.02, `tiredVoice ${tiredVoice}: ${sent.toFixed(3)} s sent for 1 s spoken`);
    await b.stop();
    mock.close();
  }
});

test('the motor style names her trembling hand and her weak side', async () => {
  const { motorStyle } = await import('../../vidu.js');
  assert.match(motorStyle({ hand: 'left' }), /Her left hand trembles slightly .* Her right arm rests weak and still on the table/);
  assert.match(motorStyle({ hand: 'right' }), /Her right hand trembles slightly .* Her left arm rests weak/);
  assert.doesNotMatch(motorStyle(), /stroke/, 'motor only: "recovering from a stroke" made her face cry through every movement');
});

test('a refused object change reaches the page as a warning', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const events = [];
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: TABLE });
  b.attach((e) => events.push(e));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  mock.got.ws.send(JSON.stringify({ type: 12, payload: { prompt_operation_ack: { success: false, error_code: 'PROMPT_OP_MODEL_NOT_SUPPORTED' } } }));
  await sleep(50);
  assert.ok(events.some((e) => e.type === 'warning' && /PROMPT_OP_MODEL_NOT_SUPPORTED/.test(e.warning.message)));
  await b.stop();
  mock.close();
});

test('handle_object finds the object even when Gemini misspells its name ("hand_sanitizer bottle")', async () => {
  const { findObject } = await import('../../public/js/profiles.js');
  const objs = [{ name: 'pen' }, { name: 'pen holder' }, { name: 'hand sanitizer bottle' }, { name: 'paper cup' }];
  assert.equal(findObject(objs, 'hand_sanitizer bottle')?.name, 'hand sanitizer bottle');
  assert.equal(findObject(objs, 'Paper-Cup')?.name, 'paper cup');
  assert.equal(findObject(objs, 'pen')?.name, 'pen', 'an exact name wins over a longer one');
  assert.equal(findObject(objs, 'sanitizer')?.name, 'hand sanitizer bottle');
  assert.equal(findObject(objs, 'remote control'), null);
  const mock = await mockVidu({ notReadyTimes: 0 });
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: TABLE, objectMode: 'reference' });
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  b.onModelMessage({ toolCall: { functionCalls: [{ id: 'x', name: 'handle_object', args: { object: 'paper_cup', action: 'pick_up' } }] } });
  await sleep(50);
  assert.equal(mock.got.signals.find((m) => m.type === 11)?.payload.prompt_operation.images[0].image_uri, TABLE[0].crop);
  await b.stop();
  mock.close();
});

test('the picture card: the page asks for her look; she leans in and looks at it without touching it, then the reset; Gemini never moves it', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const events = [];
  const card = { name: 'picture card', description: 'the white folded picture card', where: 'on the table in front of her', role: 'card' };
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: [...TABLE, card], motionTimeScale: 0.01 }); // 16 s → 160 ms
  b.attach((e) => events.push(e));
  await b.start({ imageUri: 'data:image/png;base64,AAAA' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  const texts = () => mock.got.signals.filter((m) => m.type === 9).map((m) => m.payload.text_msg.content);
  const resets = () => mock.got.signals.filter((m) => m.type === 15).length;
  // Gemini calling handle_object on the card: nothing moves
  b.onModelMessage({ toolCall: { functionCalls: [{ id: 'x', name: 'handle_object', args: { object: 'picture card', action: 'pick_up' } }] } });
  await sleep(30);
  assert.equal(texts().length, 0);
  // a name that is not on the table: ignored
  await b.lookAt('flash card');
  assert.equal(texts().length, 0);
  const done = b.lookAt('picture card');
  await sleep(20);
  assert.equal(texts().length, 1);
  assert.match(texts()[0], /leans forward a little over the table and lowers her eyes to the white folded picture card standing on the table.*looks closely at the picture on it for about four seconds.*does not touch the card.*sits back up/);
  assert.doesNotMatch(texts()[0], /picks|lifts|holds/);
  assert.equal(resets(), 0, 'no reset while she is looking');
  await done;
  await sleep(30); // the reset on its way to Vidu
  assert.equal(resets(), 1);
  assert.deepEqual(events.filter((e) => e.type === 'object.motion' || e.type === 'object.reset').map((e) => `${e.type} ${e.action ?? ''} ${e.object}`), ['object.motion look_at picture card', 'object.reset  picture card']);
  assert.equal(b.held, null, 'nothing in her hand');
  await b.stop();
  mock.close();
});

test('the picture card look is for motion mode only', async () => {
  const mock = await mockVidu({ notReadyTimes: 0 });
  const b = new ViduBridge({ apiKey: 'k', host: mock.host, objects: [{ name: 'picture card', role: 'card' }], objectMode: 'reference' });
  await b.start({ imageUri: 'data:image/png;base64,AAAA', model: 'vidu-s2' });
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(10);
  await b.lookAt('picture card');
  await sleep(30);
  assert.equal(mock.got.signals.filter((m) => m.type === 9 || m.type === 11).length, 0);
  await b.stop();
  mock.close();
});
