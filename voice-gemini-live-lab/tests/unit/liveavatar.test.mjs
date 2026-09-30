// The HeyGen LiveAvatar bridge: Gemini audio → agent.speak chunks, one utterance per reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveAvatarBridge } from '../../liveavatar.js';

const audio = (ms) => ({ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(Math.round(24000 * 2 * ms / 1000)).toString('base64') } });
const sent = (b) => b.queue.map((t) => JSON.parse(t));

// speech-like test audio: a 150 Hz tone switching on and off every 100 ms (not a steady drone)
const speech = (ms) => {
  const n = Math.round((24000 * ms) / 1000), x = new Int16Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.floor(i / 2400) % 2 ? 0 : Math.round(8000 * Math.sin((2 * Math.PI * 150 * i) / 24000));
  return { inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from(x.buffer).toString('base64') } };
};
const steady = (ms) => {
  const n = Math.round((24000 * ms) / 1000), x = new Int16Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.round(8000 * Math.sin((2 * Math.PI * 150 * i) / 24000));
  return { inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from(x.buffer).toString('base64') } };
};

test('a reply starts once 700 ms is buffered, continues in 400 ms chunks, and ends with agent.speak_end', () => {
  const b = new LiveAvatarBridge({ apiKey: 'test' });
  for (let i = 0; i < 10; i++) b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(160)] } } }); // 1.6 s
  b.onModelMessage({ serverContent: { turnComplete: true } });
  const m = sent(b);
  assert.deepEqual(m.map((x) => x.type), ['agent.speak', 'agent.speak', 'agent.speak_end']);
  assert.equal(Buffer.from(m[0].audio, 'base64').length, 24000 * 2 * 0.8, 'first chunk: the 700 ms cushion (in 160 ms steps)');
  assert.equal(Buffer.from(m[1].audio, 'base64').length, 24000 * 2 * 0.48);
  assert.equal(Buffer.from(m[2].audio, 'base64').length, 24000 * 2 * 0.32, 'the remainder rides on speak_end');
  assert.equal(b.utterance, null);
  // a turn with no audio (e.g. only the function call) sends nothing
  b.onModelMessage({ serverContent: { turnComplete: true } });
  assert.equal(sent(b).length, 3);
});

test('barge-in clears the buffer and interrupts only an utterance in progress', () => {
  const b = new LiveAvatarBridge({ apiKey: 'test' });
  b.onModelMessage({ serverContent: { interrupted: true } });
  assert.equal(sent(b).length, 0);
  b.onModelMessage({ serverContent: { modelTurn: { parts: [audio(800)] } } });
  b.onModelMessage({ serverContent: { interrupted: true } });
  assert.deepEqual(sent(b).map((x) => x.type), ['agent.speak', 'agent.interrupt']);
  assert.equal(b.buffered, 0);
});

test('a reply that turns into a steady tone is cut on the avatar and the rest is dropped', () => {
  const b = new LiveAvatarBridge({ apiKey: 'test' });
  const events = [];
  b.attach((e) => events.push(e.type));
  for (let i = 0; i < 25; i++) b.onModelMessage({ serverContent: { modelTurn: { parts: [steady(160)] } } }); // 4 s of "aaah"
  b.onModelMessage({ serverContent: { turnComplete: true } });
  const types = sent(b).map((x) => x.type);
  assert.ok(types.includes('agent.interrupt'), types.join(','));
  assert.ok(!types.includes('agent.speak_end'), 'nothing more is sent for that reply');
  assert.deepEqual(events, ['drone_cut']);
  // the next reply is normal again
  for (let i = 0; i < 6; i++) b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(160)] } } });
  b.onModelMessage({ serverContent: { turnComplete: true } });
  assert.equal(sent(b).at(-1).type, 'agent.speak_end');
});

/** A stand-in for LiveAvatar's websocket; like the real one it reports a dead utterance's end on reconnect. */
async function fakeLiveAvatar({ silentFirst = false } = {}) {
  const { WebSocketServer } = await import('ws');
  const wss = new WebSocketServer({ port: 0 });
  await new Promise((r) => wss.once('listening', r));
  const conns = [];
  wss.on('connection', (ws) => {
    const c = { ws, got: [] };
    conns.push(c);
    const quiet = silentFirst && conns.length === 1; // drops before the avatar starts talking
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      c.got.push(m);
      if (!quiet && m.type === 'agent.speak' && c.got.filter((x) => x.type === 'agent.speak').length === 1) ws.send(JSON.stringify({ type: 'agent.speak_started' }));
      if (m.type === 'agent.speak_end') ws.send(JSON.stringify({ type: 'agent.speak_ended' }));
    });
    ws.send(JSON.stringify({ type: 'session.state_updated', state: 'connected' }));
    if (conns.length > 1 && !silentFirst) ws.send(JSON.stringify({ type: 'agent.speak_ended' }));
  });
  const pageSaw = [];
  const b = new LiveAvatarBridge({ apiKey: 'test' });
  b.attach((e) => pageSaw.push(e.type));
  b.wsUrl = `ws://127.0.0.1:${wss.address().port}`;
  await b.openSocket(b.wsUrl);
  await waitUntil(() => b.ready);
  const done = () => {
    b.closed = true;
    b.ws.close();
    wss.close();
  };
  return { b, conns, pageSaw, done };
}

async function waitUntil(cond, ms = 3000) {
  for (let t = 0; t < ms && !cond(); t += 20) await new Promise((r) => setTimeout(r, 20));
  assert.ok(cond(), 'timed out');
}

const speakSeconds = (msgs) => msgs.filter((m) => m.audio).reduce((n, m) => n + Buffer.from(m.audio, 'base64').length, 0) / 48000;
const speechEvents = (saw) => saw.filter((t) => /speak|disconnected/.test(t));

test('a socket LiveAvatar drops mid-reply is reopened and the reply resumes where the avatar was', async () => {
  const { b, conns, pageSaw, done } = await fakeLiveAvatar();
  for (let i = 0; i < 10; i++) b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(200)] } } }); // 2 s sent
  await waitUntil(() => conns[0].got.length === 4);
  await new Promise((r) => setTimeout(r, 600)); // the avatar has spoken ~0.6 s of it
  conns[0].ws.terminate(); // dropped without a close frame (1006), as LiveAvatar does
  await waitUntil(() => pageSaw.includes('reconnected'));
  for (let i = 0; i < 5; i++) b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(200)] } } }); // 1 s more
  b.onModelMessage({ serverContent: { turnComplete: true } });
  await waitUntil(() => conns[1]?.got.some((m) => m.type === 'agent.speak_end'));
  const resent = speakSeconds(conns[1].got);
  assert.ok(resent > 2.6 && resent < 2.95, `resent ${resent.toFixed(2)} s: the unheard ~1.8 s (from 0.4 s before the cut) plus the 1 s that came later`);
  assert.equal(conns[1].got.at(-1).type, 'agent.speak_end');
  await waitUntil(() => pageSaw.includes('agent.speak_ended'));
  assert.deepEqual(speechEvents(pageSaw), ['agent.speak_started', 'agent.speak_ended'], 'the page sees one reply, no disconnect');
  done();
});

test('a socket dropped before the avatar started talking resends the whole reply, and the page sees it start', async () => {
  const { b, conns, pageSaw, done } = await fakeLiveAvatar({ silentFirst: true });
  for (let i = 0; i < 4; i++) b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(200)] } } }); // first 0.8 s chunk
  await waitUntil(() => conns[0].got.length === 1);
  conns[0].ws.terminate();
  await waitUntil(() => pageSaw.includes('reconnected'));
  for (let i = 0; i < 5; i++) b.onModelMessage({ serverContent: { modelTurn: { parts: [speech(200)] } } });
  b.onModelMessage({ serverContent: { turnComplete: true } });
  await waitUntil(() => pageSaw.includes('agent.speak_ended'));
  assert.ok(Math.abs(speakSeconds(conns[1].got) - 1.8) < 0.01, 'all of it: 0.8 s resent + 1 s');
  assert.deepEqual(speechEvents(pageSaw), ['agent.speak_started', 'agent.speak_ended']);
  done();
});

// ---- broken-reply detectors (audio-io.js) ---------------------------------------------------
import { SilenceDetector, wordMatch, speechWords, transcriptRecall, voiceTemperature, MIN_VOICE_TEMPERATURE } from '../../public/js/audio-io.js';

const pcm = (parts) => {
  const out = [];
  for (const [ms, amp, on] of parts) {
    const n = Math.round((24000 * ms) / 1000);
    for (let i = 0; i < n; i++) out.push(on ? Math.round(amp * Math.sin((2 * Math.PI * 180 * i) / 24000)) : 0);
  }
  return Int16Array.from(out);
};

test('a temperature override is never sent below the floor where Gemini\'s voice breaks', () => {
  assert.equal(MIN_VOICE_TEMPERATURE, 1);
  assert.equal(voiceTemperature(0.15), 1); // the saved setting that broke Ben's voice in Chrome
  assert.equal(voiceTemperature(0), 1);
  assert.equal(voiceTemperature('x'), 1);
  assert.equal(voiceTemperature(1.3), 1.3);
  assert.equal(voiceTemperature(2), 1.5); // the words garble at 2.0
});

test('silence after the first word is caught; normal pauses are not', () => {
  const firstWordThenQuiet = pcm([[500, 8000, true], [7000, 0, false]]);
  assert.equal(new SilenceDetector().push(firstWordThenQuiet), true);
  // Maria's effortful speech: pauses of several seconds between words are normal
  const speechWithPauses = pcm([[600, 8000, true], [3500, 0, false], [600, 8000, true], [4500, 0, false], [500, 8000, true]]);
  assert.equal(new SilenceDetector().push(speechWithPauses), false);
  // silence before any speech (the reply has not started) is fine
  assert.equal(new SilenceDetector().push(pcm([[5000, 0, false]])), false);
});

test('transcript comparison ignores fillers, stutters and digits vs words', () => {
  // a word written whole on one side and in parts on the other (seen with Ben's "grand... kids", "wood... work")
  assert.equal(transcriptRecall('Wife... Linda. Kids... two... grand... kids. Fishing... um... wood... work.', 'Wife, Linda. Kids, two. Grandkids. Fishing, um, woodwork.'), 1);
  assert.equal(transcriptRecall('Two grandkids.', 'Two grand kids.'), 1);
  // the transcriber's spelling of a word Gemini did say
  assert.equal(transcriptRecall('Tired... words... hard...', 'teared words hard'), 1);
  assert.equal(transcriptRecall('Tired... words... hard...', 'Tiered words hard'), 1);
  // but a different short word is still a miss
  assert.ok(transcriptRecall('Tired... head... fog.', 'Tired, uh, fog.') < 0.7);
  assert.deepEqual(speechWords('O... one... uh... two... ugh...'), ['one', 'two']);
  assert.equal(wordMatch('O... one... uh... two... ugh...', 'Oh, one, uh, two, uh'), 1);
  assert.equal(wordMatch('c... c... c... ah... no...', '[sound] Ah, no.'), 1);
  assert.equal(wordMatch('k... k... key...', 'K- key'), 1);
  assert.equal(wordMatch('Count from 1 to 10', 'count from one to ten'), 1);
  assert.ok(wordMatch('Tired... head... fog', 'I went to the store yesterday') < 0.3);
  // false starts and cut-off words, as Gemini writes them vs as they are heard
  assert.equal(transcriptRecall('one... two... thr... uh... two...', 'One, two, three, uh, two'), 1);
  assert.equal(transcriptRecall('k... ke... key...', 'k k key'), 1);
  assert.equal(transcriptRecall('Uh... do... doing... okay. Word... hard.', 'Uh, do- doing okay, w- word hard.'), 1);
  assert.ok(transcriptRecall('Tired... uh... head... fog', 'Hired') < 0.5);
  assert.equal(transcriptRecall('One... uh... two... hard... ugh... sorry.', 'One, uh, too hard. Uh, sorry.'), 1);
});

test('apraxic attempts before a word count as that word, however the transcriber writes them', async () => {
  const { transcriptRecall } = await import('../../public/js/audio-io.js');
  assert.equal(transcriptRecall('nuh... ni... knife...', 'N- n- knife'), 1);
  assert.equal(transcriptRecall('Suh... stroke... mouth... no... work...', 's- stroke [pause] mouth [pause] no [pause] work'), 1);
  assert.equal(transcriptRecall('Ugh... s... si... si... zzers... scissors.', 'S- s- sci- sci- -ssors scissors'), 1);   // a distorted ending
  assert.equal(transcriptRecall('Ugh... si... si... sizzer... si... scissors.', 'S- s- sci- scissor s- scissors'), 1);   // a longer distorted try
  assert.equal(transcriptRecall('caw... caw... coffee... drink... uh... uh... cup...', 'Co-, co-, coffee. Drink uh, uh, cup.'), 1);   // Ben, 30 Nov
  assert.ok(transcriptRecall('nuh... ni... knife...', 'fork') < 0.5, 'a different word is still a miss');
  assert.ok(transcriptRecall('Daughter... Ana... drive... here.', 'daughter') < 0.5, 'missing real words are still misses');
});
