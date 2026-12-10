// Voice bench, step 1: real replies from the patient, with the app's own Gemini Live setup (profile prompt,
// voice, codes tool), through the lab's relay (no avatar). Each reply's audio is saved as a 24 kHz WAV.
//   node scripts/voice-bench/record.mjs [maria|ben] [port]
import { WebSocket } from 'ws';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PROFILES, buildSystemPrompt, PATIENT_STATE_TOOL } from '../../public/js/profiles.js';
import { wav } from './wav.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, '.cache', 'voice-bench');
const who = process.argv[2] ?? 'maria';
const port = Number(process.argv[3] ?? 8787);
const p = DEFAULT_PROFILES[who];
const QUESTIONS = [
  'Hi Maria, how are you feeling today?',
  'Can you tell me what happened to you?',
  'What did you do for work before?',
  'Who brought you here today?',
  'Can you count from one to five for me?',
  'What would you most like to get better at?',
].map((q) => q.replace('Maria', p.name));

await mkdir(OUT, { recursive: true });
const ws = new WebSocket(`ws://127.0.0.1:${port}/live?backend=vertex`);
const setup = {
  model: 'gemini-3.8-live',
  generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: p.voice } } } },
  systemInstruction: { parts: [{ text: buildSystemPrompt(p, { emitCodes: true }) }] },
  tools: [{ functionDeclarations: [PATIENT_STATE_TOOL] }],
  outputAudioTranscription: {},
};
let reply = null;
let done = null;
const ready = new Promise((resolve, reject) => {
  ws.on('open', () => ws.send(JSON.stringify({ setup })));
  ws.on('error', reject);
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.setupComplete || m.setup_complete) resolve();
    if (m.error) console.log('error', JSON.stringify(m.error).slice(0, 300));
    for (const fc of m.toolCall?.functionCalls ?? []) ws.send(JSON.stringify({ toolResponse: { functionResponses: [{ id: fc.id, name: fc.name, response: { result: 'ok' } }] } }));
    const sc = m.serverContent;
    if (!sc || !reply) return;
    for (const part of sc.modelTurn?.parts ?? []) if (part.inlineData?.data) reply.audio.push(Buffer.from(part.inlineData.data, 'base64'));
    if (sc.outputTranscription?.text) reply.text += sc.outputTranscription.text;
    if (sc.turnComplete) done?.();
  });
});
await Promise.race([ready, new Promise((_, r) => setTimeout(() => r(new Error('no setupComplete in 20 s')), 20000))]);
const index = [];
for (const [i, q] of QUESTIONS.entries()) {
  reply = { audio: [], text: '' };
  const finished = new Promise((r) => (done = r));
  ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: q }] }], turnComplete: true } }));
  await Promise.race([finished, new Promise((r) => setTimeout(r, 25000))]);
  const pcm = Buffer.concat(reply.audio);
  const file = `${who}-${String(i + 1).padStart(2, '0')}.wav`;
  await writeFile(path.join(OUT, file), wav(pcm));
  index.push({ file, question: q, transcript: reply.text.trim(), seconds: +(pcm.length / 48000).toFixed(2) });
  console.log(`${file}: ${(pcm.length / 48000).toFixed(1)} s  "${reply.text.trim()}"`);
  await new Promise((r) => setTimeout(r, 800));
}
ws.close();
await writeFile(path.join(OUT, `${who}-index.json`), JSON.stringify(index, null, 2));
