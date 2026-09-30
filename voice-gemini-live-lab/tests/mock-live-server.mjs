// Minimal mock of the Gemini Live API (BidiGenerateContent) for offline UI tests.
// For any text input it sends: a set_patient_state call (emotion 6, motion 9),
// ~1.4 s of synthetic 24 kHz speech with output transcription, then turnComplete.
// Special inputs: "interrupt test" (audio then `interrupted`), "goaway test" (GoAway).
//   PORT=8798 node tests/mock-live-server.mjs
import { WebSocketServer } from 'ws';

const port = Number(process.env.PORT || 8798);
const wss = new WebSocketServer({ port });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pcmChunk = (ms, phase) => {
  const n = Math.round(24 * ms);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = (phase + i) / 24000;
    const env = 0.5 + 0.5 * Math.sin(t * 2 * Math.PI * 4); // ~4 syllables per second
    buf.writeInt16LE(Math.round(Math.sin(t * 2 * Math.PI * 180) * env * 9000), i * 2);
  }
  return buf.toString('base64');
};

wss.on('connection', (ws) => {
  const send = (o) => ws.send(Buffer.from(JSON.stringify(o))); // Google sends binary frames
  ws.on('message', async (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.setup) {
      console.log(`[mock] setup model=${msg.setup.model} modalities=${msg.setup.generationConfig?.responseModalities}`);
      send({ setupComplete: {} });
      send({ sessionResumptionUpdate: { newHandle: 'mock-handle-1', resumable: true } });
      return;
    }
    if (msg.toolResponse) return console.log('[mock] toolResponse', JSON.stringify(msg.toolResponse.functionResponses));
    const text = msg.realtimeInput?.text;
    if (!text) return;
    console.log(`[mock] text: ${text}`);
    if (text === 'goaway test') return send({ goAway: { timeLeft: '5s' } });
    if (text === 'interrupt test') {
      for (let i = 0; i < 4; i++) {
        send({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: pcmChunk(120, i * 2880) } }] } } });
        await sleep(100);
      }
      return send({ serverContent: { interrupted: true } });
    }
    await sleep(450);
    send({ toolCall: { functionCalls: [{ id: 'fc-1', name: 'set_patient_state', args: { emotionCode: 6, motionCode: 9, intensity: 0.8 } }] } });
    const words = ['Uh... ', "it's... ", 'the... ', 'ugh. ', 'Key. ', 'Key!'];
    for (let i = 0; i < 12; i++) {
      send({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: pcmChunk(120, i * 2880) } }] } } });
      if (i % 2 === 0) send({ serverContent: { outputTranscription: { text: words[i / 2] } } });
      await sleep(110);
    }
    send({ serverContent: { generationComplete: true } });
    send({ serverContent: { turnComplete: true } });
  });
});
console.log(`[mock] Gemini Live mock on ws://127.0.0.1:${port}/`);
