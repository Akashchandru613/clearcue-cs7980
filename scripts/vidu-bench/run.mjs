// Vidu object-interaction bench: one scripted Vidu S2 session per condition, recorded by Vidu, with no
// Gemini and no microphone. Each cycle picks up a table object, holds it, and puts it back, while a short
// spoken phrase drives the lips the way a real reply would. The recording and an event log (when each
// signal went out, when Vidu applied it) go to .cache/vidu-bench/ for analyze.py and judge.mjs.
//
//   node scripts/vidu-bench/run.mjs --condition A [--cycles 3] [--object cup] [--image path] [--dry-run]
//
// Conditions (what changes, everything else equal):
//   A  current app: the object's reference image only (prompt_operation switch on pick-up, remove on put-down)
//   B  motion style (type 97) + a staged, slow, trembling pick-up/put-down description (type 9) + the reference image
//   C  as B without the reference image: the motion description alone
//   D  as B, but the motion comes from our own Vidu action library (matched on a short type 9 trigger)
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { ViduBridge, call, getLive, getRecording, objectMotion, motorStyle, RESET_AFTER_MS } from '../../vidu.js';
import { OUT, ROOT, sleep, loadEnv, exists, findScene, whereHer, cropObject, phrasePcm } from './lib.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : a), []));
const condition = String(args.condition ?? '').toUpperCase();
if (!['A', 'B', 'C', 'D', 'E', 'F'].includes(condition)) throw new Error('--condition A|B|C|D|E|F');
// F: the app's own per-object motion texts (vidu.js objectMotion) over a sequence of objects and actions, each
//    followed by the app's reset to the starting pose (vidu.js RESET_AFTER_MS; --reset-ms 0 turns it off),
//    --sequence "pen:pick_up,tissue box:take_one,hand sanitizer:pick_up,clipboard:pick_up"
const cycles = Number(args.cycles ?? 3);
const imagePath = path.resolve(args.image ?? path.join(ROOT, 'public', 'test-assets', 'maria-vidu-table.jpg'));
const dry = Boolean(args['dry-run']);

const env = await loadEnv();
const host = env.VIDU_HOST || 'api.vidu.com';
await mkdir(OUT, { recursive: true });

// ---- the scene and the target object ----
const scene = await findScene(env, imagePath);
const want = String(args.object ?? 'cup');
const target = scene.objects.find((o) => o.name.includes(want));
if (!target) throw new Error(`No "${want}" on the table: ${scene.objects.map((o) => o.name).join(', ')}`);
const center = (o) => [(o.box.xmin + o.box.xmax) / 2, (o.box.ymin + o.box.ymax) / 2];
const [tx, ty] = center(target);
const neighbours = scene.objects
  .filter((o) => o !== target)
  .map((o) => ({ o, d: Math.hypot(center(o)[0] - tx, (center(o)[1] - ty) * 0.6) }))
  .sort((a, b) => a.d - b.d)
  .filter((n, i) => i < 2 && n.d < 260)
  .map((n) => n.o.name);
const name = target.name;
const desc = target.description || `the ${name}`;
const where = whereHer(target);
const crop = await cropObject(imagePath, target.box, path.join(OUT, `crop-${name.replace(/\W+/g, '-')}.jpg`));

// ---- what each condition sends ----
const STYLE = 'An elderly woman recovering from a stroke. Every movement she makes is slow, small and careful. Her left hand trembles slightly whenever she lifts or holds something. Her right arm rests weak and still on the table. The things on the table stay where they are unless she picks one up.';
const clear = neighbours.length ? `, clear of the ${neighbours.join(' and the ')} beside it` : '';
const PICK = `Very slowly, over about five seconds, she leans forward a little and reaches out with her trembling left hand toward ${desc} on the table ${where}. Her hand pauses once in the air, unsteady, before her shaking fingers close around the ${name}. She lifts the ${name} straight up${clear}, a few centimetres above the table, and holds it unsteadily; it shakes slightly in her hand. Her right arm stays resting on the table. The other things on the table stay exactly where they are.`;
const PUT = `Slowly, with her trembling left hand, she lowers the ${name} straight down onto the same spot on the table where it stood, lets go of it carefully and rests her hand on the table beside it. The other things on the table stay exactly where they are.`;
const HOLD = `The character holds this same ${name} (${desc}) in her left hand, lifted a little above the table; her hand trembles slightly.`;
// the line the app sends today (vidu.js handleObject, objectMode 'reference')
const LINE_A = `She slowly picks up ${desc} from the table ${where} with her left hand. It is that same ${name} from the table, not a new one; her right hand stays resting; nothing else on the table changes.`;
const TRIGGER_PICK = `pick up the ${name}`;
const TRIGGER_PUT = `put down the ${name}`;

// ---- round 2 (after A-C): no reference image; low lift (elbow stays down); put back between its neighbours;
// the pick-up as timed sub-movements (E) or as one library action (D); a reset to the starting picture once
// she is at rest; a motion-only style (C's "recovering from a stroke" also made her face cry) ----
const STYLE2 = 'Her movements are slow, small and careful. Her left hand trembles slightly whenever she moves it or holds something. Her right arm rests weak and still on the table. The things on the table stay where they are unless she picks one up.';
const between = neighbours.length === 2 ? `between the ${neighbours[0]} and the ${neighbours[1]}` : neighbours.length ? `next to the ${neighbours[0]}` : 'where it stood';
const STAGES = [
  [0, `Slowly she moves her trembling left hand toward the ${name} on the table to her left, then stops halfway for a moment, unsure.`],
  [2500, `Her shaking fingers slowly close around the ${name}. Her elbow stays on the table.`],
  [5000, `Keeping her elbow on the table, she lifts the ${name} only a little off the table and holds it unsteadily, her hand trembling.`],
];
const PUT2 = [
  [0, `Keeping her elbow on the table, she slowly sets the ${name} back down on the same spot, ${between}, and lets go.`],
  [3000, `She rests her left hand on the table next to the ${name}.`],
];
const LIB_PICK = `Very slowly she reaches with her trembling left hand to the ${name} on the table to her left, pauses once, then her shaking fingers close around it. Keeping her elbow on the table, she lifts it only a little off the table and holds it unsteadily. Her right arm stays still. The other things on the table stay in place.`;
const LIB_PUT = `Slowly, with her trembling left hand, she sets the ${name} back down on the same spot on the table, ${between}, lets go and rests her hand beside it. The other things on the table stay in place.`;
const RESET_AFTER_PUT_MS = 7500;

const plan = { condition, cycles, image: path.basename(imagePath), target: { name, desc, where, box: target.box, neighbours }, texts: {} };
if (condition === 'A') plan.texts = { pickUpReference: LINE_A };
if (condition === 'B') plan.texts = { style: STYLE, pick: PICK, put: PUT, hold: HOLD };
if (condition === 'C') plan.texts = { style: STYLE, pick: PICK, put: PUT };
if (condition === 'D') plan.texts = { style: STYLE2, triggerPick: TRIGGER_PICK, triggerPut: TRIGGER_PUT, library: { pick: LIB_PICK, put: LIB_PUT }, resetAfterPutMs: RESET_AFTER_PUT_MS };
if (condition === 'E') plan.texts = { style: STYLE2, stages: STAGES, put: PUT2, resetAfterPutMs: RESET_AFTER_PUT_MS };

// F: each object as the app sends it (app.js placeOf: her side, what it lies on or under)
const placed = (o) => {
  const x = (o.box.xmin + o.box.xmax) / 2;
  const side = x < 200 ? 'far right' : x < 400 ? 'right' : x <= 600 ? 'front' : x <= 800 ? 'left' : 'far left';
  const on = /\b(?:lying|resting|sitting|standing|placed)?\s*on (?:top of )?(the [a-z ]+?)(?=$|,| and | next| beside| near| by)/.exec(o.relation ?? '')?.[1] ?? null;
  const under = /\b(?:under|underneath|beneath)(?: the edge of)? (the [a-z ]+?)(?=$|,| and | next| beside| near| by)/.exec(o.relation ?? '')?.[1] ?? null;
  return { name: o.name, description: o.description, where: whereHer(o), side, on, under };
};
const SEQUENCE = String(args.sequence ?? 'pen:pick_up,tissue box:take_one,hand sanitizer:pick_up,clipboard:pick_up')
  .split(',')
  .map((s) => s.split(':').map((x) => x.trim()))
  .map(([obj, action]) => {
    const o = scene.objects.find((x) => x.name === obj) ?? scene.objects.find((x) => x.name.includes(obj));
    if (!o) throw new Error(`No "${obj}" on the table`);
    return { object: o.name, action, text: objectMotion(action, placed(o))[0][1] };
  });
if (condition === 'F') plan.texts = { style: motorStyle({ hand: 'left' }), sequence: SEQUENCE };

const p1 = await phrasePcm('Cup... okay.', 'phrase-cup-okay');
const p2 = await phrasePcm('There.', 'phrase-there');

// ---- our action library (condition D), made once and reused ----
async function actionLibrary() {
  const file = path.join(OUT, 'action-library.json');
  const saved = (await exists(file)) ? JSON.parse(await readFile(file, 'utf8')) : {};
  if (saved.id && saved.listed && !saved.listed.error) return saved;
  const idOf = (r) => r?.id ?? r?.action_library?.id ?? r?.library?.id ?? r?.data?.id;
  // reuse the library a run already made (or one named with --library), never make a second one
  let id = args.library ? String(args.library) : saved.id;
  if (!id) {
    const lib = await call(host, env.VIDU_API_KEY, '/live/v1/action-libraries', { method: 'POST', body: { name: 'VOICE patient actions', description: 'Slow, trembling one-handed object actions for a post-stroke patient' } });
    id = String(idOf(lib));
    if (!id || id === 'undefined') throw new Error(`Unexpected action-library response: ${JSON.stringify(lib).slice(0, 300)}`);
  }
  await writeFile(file, JSON.stringify({ id }, null, 2));
  const have = await call(host, env.VIDU_API_KEY, `/live/v1/action-libraries/${id}/actions`).catch(() => ({}));
  const names = new Set(JSON.stringify(have).match(/"name":"[^"]*"/g)?.map((s) => s.slice(8, -1)) ?? []);
  const actions = [
    { name: 'pick up cup', description: LIB_PICK },
    { name: 'put down cup', description: LIB_PUT },
  ];
  const made = [];
  for (const a of actions) {
    if (a.description.length > 500) throw new Error(`${a.name}: description is ${a.description.length} chars (max 500)`);
    if (!names.has(a.name)) made.push(await call(host, env.VIDU_API_KEY, `/live/v1/action-libraries/${id}/actions`, { method: 'POST', body: a }));
  }
  const listed = await call(host, env.VIDU_API_KEY, `/live/v1/action-libraries/${id}/actions`).catch((e) => ({ error: e.message }));
  const out = { id, created: made, listed };
  await writeFile(file, JSON.stringify(out, null, 2));
  return out;
}

if (dry) {
  console.log(JSON.stringify({ ...plan, phrases: { p1S: p1.length / 48000, p2S: p2.length / 48000 }, cropBytes: crop.length }, null, 2));
  process.exit(0);
}

const library = condition === 'D' ? await actionLibrary() : null;

// ---- the session ----
const t0 = Date.now();
const events = [];
const rel = () => +((Date.now() - t0) / 1000).toFixed(2);
const ev = (kind, detail = {}) => {
  events.push({ t: rel(), wall: Date.now(), kind, ...detail });
  console.log(`[${rel().toFixed(1)}s] ${kind}${Object.keys(detail).length ? ` ${JSON.stringify(detail).slice(0, 160)}` : ''}`);
};
const applied = [];
const bridge = new ViduBridge({ apiKey: env.VIDU_API_KEY, host, log: (m) => ev('log', { m }), sendStudentText: false, sendCodes: false });
let ready = null;
const readyP = new Promise((r) => (ready = r));
bridge.attach((e) => {
  if (e.type === 'session.connected') ready();
  if (e.type === 'vidu.applied') applied.push({ ...e, t: rel() });
  if (e.type !== 'vidu.applied') ev(`event:${e.type}`, e.error || e.warning ? { error: e.error, warning: e.warning } : {});
});

async function speak(pcm) {
  for (let off = 0; off < pcm.length; off += 4800) {
    bridge.sendAudio(pcm.subarray(off, Math.min(pcm.length, off + 4800)));
    await sleep(100);
  }
}
/** from `since`, wait at least minS and, while the reference-image change `seq` is not yet applied, up to maxS */
async function hold(since, seq, minS, maxS) {
  const el = () => (Date.now() - since) / 1000;
  while (el() < maxS) {
    if (el() >= minS && (seq == null || applied.some((a) => a.seq === seq))) break;
    await sleep(200);
  }
}

let ops = 0;
const switchRef = () => bridge.signal(11, { prompt_operation: { op_type: 'switch', images: [{ image_uri: crop, image_id: `${name.replace(/\W+/g, '-')}-${++ops}`, kind: 'object', user_text: condition === 'A' ? LINE_A : HOLD }] } });
const removeRef = () => bridge.signal(11, { prompt_operation: { op_type: 'remove', images: [{ image_id: `${name.replace(/\W+/g, '-')}-${ops}` }] } });

let info;
try {
  info = await bridge.start({ imageUri: `data:image/jpeg;base64,${(await readFile(imagePath)).toString('base64')}`, model: 'vidu-s2', actions: condition === 'D', actionLibraryId: library?.id ?? null, record: true });
  ev('created', { liveId: info.sessionId });
  await Promise.race([readyP, sleep(90_000).then(() => { throw new Error('character not ready after 90 s'); })]);
  ev('ready');
  if (condition !== 'A') {
    bridge.motionStyle(condition === 'F' ? motorStyle({ hand: 'left' }) : condition === 'D' || condition === 'E' ? STYLE2 : STYLE);
    ev('style');
  }
  await sleep(4000); // untouched frames to compare against
  // F: one action every 18 s (Vidu plays it ~4 s after the text and returns her to rest by ~9-14 s)
  for (const [k, step] of SEQUENCE.entries()) {
    if (condition !== 'F') break;
    const t = Date.now();
    bridge.text(9, step.text);
    ev('pick', { cycle: k + 1, object: step.object, action: step.action, seq: null });
    // as the app does (vidu.js playMotion): back to the starting pose once the movement is over (--reset-ms 0: never)
    const resetMs = Number(args['reset-ms'] ?? RESET_AFTER_MS);
    if (resetMs > 0) setTimeout(() => { bridge.resetPose(); ev('reset', { cycle: k + 1 }); }, resetMs);
    await sleep(500);
    await speak(p1);
    await hold(t, null, 18, 18);
    ev('put', { cycle: k + 1, seq: null }); // marks the end of the step's window for analyze.py
  }
  for (let c = 1; c <= cycles && (condition === 'D' || condition === 'E'); c++) {
    // round 2: timed sub-movements (E) or one library action (D), then put back, then a reset once at rest
    const tPick = Date.now();
    ev('pick', { cycle: c, seq: null });
    if (condition === 'D') bridge.text(9, TRIGGER_PICK);
    const staged = condition === 'E'
      ? Promise.all(STAGES.map(([ms, text], i) => sleep(ms).then(() => { bridge.text(9, text); ev('stage', { cycle: c, i }); })))
      : Promise.resolve();
    await sleep(500);
    await speak(p1);
    await staged;
    await hold(tPick, null, 10, 10);
    const tPut = Date.now();
    ev('put', { cycle: c, seq: null });
    if (condition === 'D') bridge.text(9, TRIGGER_PUT);
    const putting = condition === 'E'
      ? Promise.all(PUT2.map(([ms, text], i) => sleep(ms).then(() => { bridge.text(9, text); ev('put-stage', { cycle: c, i }); })))
      : Promise.resolve();
    await sleep(500);
    await speak(p2);
    await putting;
    await hold(tPut, null, RESET_AFTER_PUT_MS / 1000, RESET_AFTER_PUT_MS / 1000);
    bridge.resetPose();
    ev('reset', { cycle: c });
    await hold(tPut, null, 10, 10);
  }
  for (let c = 1; c <= cycles && !['D', 'E', 'F'].includes(condition); c++) {
    // pick up
    const tPick = Date.now();
    let seq = null;
    if (condition === 'A') seq = switchRef();
    if (condition === 'B' || condition === 'C') bridge.text(9, PICK);
    if (condition === 'D') bridge.text(9, TRIGGER_PICK);
    if (condition === 'B' || condition === 'D') seq = switchRef();
    ev('pick', { cycle: c, seq });
    await sleep(500);
    await speak(p1);
    await hold(tPick, seq, 10, 14);
    // put down
    const tPut = Date.now();
    let seq2 = null;
    if (condition === 'A') seq2 = removeRef();
    if (condition === 'B' || condition === 'C') bridge.text(9, PUT);
    if (condition === 'D') bridge.text(9, TRIGGER_PUT);
    if (condition === 'B' || condition === 'D') seq2 = removeRef();
    ev('put', { cycle: c, seq: seq2 });
    await sleep(500);
    await speak(p2);
    await hold(tPut, seq2, 9, 13);
  }
  await sleep(3000);
} catch (err) {
  ev('error', { message: err.message });
} finally {
  await bridge.stop('bench done');
  ev('stopped');
}

// ---- cost, recording ----
const liveId = bridge.liveId;
const tag = `${condition}-${new Date(t0).toISOString().slice(11, 19).replace(/:/g, '')}-${liveId ?? 'none'}`;
const result = { ...plan, liveId, tag, t0, events, applied, actionLibrary: library?.id ?? null };
await writeFile(path.join(OUT, `${tag}.json`), JSON.stringify(result, null, 2));
if (!liveId) process.exit(1);
await sleep(3000);
result.live = await getLive(host, env.VIDU_API_KEY, liveId).catch((e) => ({ error: e.message }));
console.log(`billed ${result.live?.billed_seconds ?? '?'} s, ${result.live?.credits_cost ?? '?'} credits`);

const findUrl = (o) => {
  if (!o || typeof o !== 'object') return null;
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === 'string' && /^https?:\/\//.test(v) && (/\.mp4(\?|$)/i.test(v) || /video|url|record/i.test(k))) return v;
    const inner = findUrl(v);
    if (inner) return inner;
  }
  return null;
};
let url = null;
for (let i = 0; i < 36 && !url; i++) {
  const rec = await getRecording(host, env.VIDU_API_KEY, liveId).catch((e) => ({ error: e.message }));
  result.recording = rec;
  url = findUrl(rec);
  if (!url) await sleep(10_000);
}
if (url) {
  const res = await fetch(url);
  const file = path.join(OUT, `${tag}.mp4`);
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
  result.video = path.basename(file);
  console.log(`recording saved: ${file}`);
} else console.log(`no recording URL yet: ${JSON.stringify(result.recording).slice(0, 300)}`);
await writeFile(path.join(OUT, `${tag}.json`), JSON.stringify(result, null, 2));
