// Shared helpers for the Vidu object-interaction bench (run.mjs, judge.mjs).
// Nothing here prints a secret: keys are read from .env and only sent to their own services.
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const OUT = path.join(ROOT, '.cache', 'vidu-bench');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function loadEnv() {
  const text = await readFile(path.join(ROOT, '.env'), 'utf8');
  const env = {};
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

export async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Gemini on Vertex AI (global endpoint), with the project's bound API key. */
export async function vertexGenerate(env, model, request, timeoutMs = 60000) {
  const url = `https://aiplatform.googleapis.com/v1/projects/${env.GOOGLE_CLOUD_PROJECT}/locations/global/publishers/google/models/${model}:generateContent`;
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GOOGLE_CLOUD_API_KEY }, body: JSON.stringify(request), signal: AbortSignal.timeout(timeoutMs) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Vertex ${model}: HTTP ${res.status} ${body.error?.message ?? ''}`);
  return body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
}

// The same object finder as the app (server.js findSceneObjects), so the bench sees the table as a session does.
const SCENE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    objects: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING', description: 'Short everyday name, 1-3 words, lower case, unique in the list (e.g. "paper cup", "tissue box", "pen")' },
          description: { type: 'STRING', description: 'What it looks like: colour, material, kind (e.g. "a brown paper coffee cup")' },
          pickable: { type: 'BOOLEAN', description: 'Could a seated person pick it up with one hand' },
          relation: { type: 'STRING', description: 'Where it is relative to the other objects, in a few words, without left or right (e.g. "lying on the clipboard", "between the stethoscope and the brochure", "behind the folder"); empty if alone' },
          box_2d: { type: 'ARRAY', items: { type: 'INTEGER' }, description: '[ymin, xmin, ymax, xmax], normalised 0-1000' },
        },
        required: ['name', 'description', 'pickable', 'box_2d'],
      },
    },
  },
  required: ['objects'],
};

/** The objects on the table (cached per image, so every bench run sees the same list). */
export async function findScene(env, imagePath) {
  const bytes = await readFile(imagePath);
  const key = createHash('sha1').update(bytes).digest('hex').slice(0, 12);
  const cache = path.join(OUT, `scene-${key}.json`);
  if (await exists(cache)) return JSON.parse(await readFile(cache, 'utf8'));
  const mime = /\.png$/i.test(imagePath) ? 'image/png' : 'image/jpeg';
  const text = await vertexGenerate(env, 'gemini-3.8-flash', {
    contents: [{ role: 'user', parts: [
      { inlineData: { mimeType: mime, data: bytes.toString('base64') } },
      { text: 'This picture shows a patient at a table. List every separate object that is on the table or in the patient\'s hands: not the table, the chair, the walls, the patient or the patient\'s clothes. One entry per object (two pens are two entries, named "pen" and "second pen"). Give each a short everyday name, a short visual description, whether one hand could pick it up, and its bounding box.' },
    ] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: SCENE_SCHEMA, temperature: 0 },
  });
  const seen = new Set();
  const objects = (JSON.parse(text).objects ?? [])
    .filter((o) => Array.isArray(o.box_2d) && o.box_2d.length === 4 && o.name)
    .map((o) => {
      let name = String(o.name).toLowerCase().trim().slice(0, 40);
      for (let n = 2; seen.has(name); n++) name = `${String(o.name).toLowerCase().trim()} ${n}`;
      seen.add(name);
      const [ymin, xmin, ymax, xmax] = o.box_2d.map((v) => Math.min(1000, Math.max(0, Number(v) || 0)));
      return { name, description: String(o.description ?? '').slice(0, 160), relation: String(o.relation ?? '').replace(/\b(left|right)\b/gi, '').replace(/\s+/g, ' ').trim().slice(0, 120), pickable: o.pickable !== false, box: { ymin, xmin, ymax, xmax } };
    });
  await mkdir(OUT, { recursive: true });
  await writeFile(cache, JSON.stringify({ image: path.basename(imagePath), objects }, null, 2));
  return { image: path.basename(imagePath), objects };
}

/** Where an object stands, from the patient's side, in the third person (app.js placeOf → whereHer). */
export function whereHer(o) {
  const b = o.box;
  const x = (b.xmin + b.xmax) / 2;
  const hers = x < 200 ? 'far to her right' : x < 400 ? 'to her right' : x <= 600 ? 'in front of her' : x <= 800 ? 'to her left' : 'far to her left';
  const depth = b.ymax >= 960 ? 'at the front edge of the table, nearest the clinician' : b.ymax <= 920 ? 'close to her, within easy reach' : 'in the middle of the table';
  return `${hers}, ${depth}${o.relation ? `, ${o.relation}` : ''}`;
}

export async function imageSize(p) {
  const { stdout } = await run('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', p]);
  return { w: Number(/pixelWidth: (\d+)/.exec(stdout)[1]), h: Number(/pixelHeight: (\d+)/.exec(stdout)[1]) };
}

/** The object cut out of the picture with an 8% margin, at most 512 px, as a JPEG data URI (app.js cropObject). */
export async function cropObject(imagePath, box, outPath) {
  const { w: W, h: H } = await imageSize(imagePath);
  const pad = 0.08;
  const w = ((box.xmax - box.xmin) / 1000) * W;
  const h = ((box.ymax - box.ymin) / 1000) * H;
  const x = Math.max(0, Math.round((box.xmin / 1000) * W - w * pad));
  const y = Math.max(0, Math.round((box.ymin / 1000) * H - h * pad));
  const cw = Math.round(Math.min(W - x, w * (1 + 2 * pad)));
  const ch = Math.round(Math.min(H - y, h * (1 + 2 * pad)));
  await run('sips', ['-s', 'format', 'jpeg', '-c', String(ch), String(cw), '--cropOffset', String(y), String(x), imagePath, '--out', outPath]);
  await run('sips', ['-Z', '512', outPath]);
  return `data:image/jpeg;base64,${(await readFile(outPath)).toString('base64')}`;
}

/** A short spoken phrase as 24 kHz 16-bit mono PCM (macOS say + afconvert), cached. */
export async function phrasePcm(text, name) {
  const raw = path.join(OUT, `${name}.pcm`);
  if (await exists(raw)) return readFile(raw);
  await mkdir(OUT, { recursive: true });
  const aiff = path.join(OUT, `${name}.aiff`);
  const wav = path.join(OUT, `${name}.wav`);
  await run('say', ['-v', 'Samantha', '-r', '120', '-o', aiff, text]);
  await run('afconvert', ['-f', 'WAVE', '-d', 'LEI16@24000', '-c', '1', aiff, wav]);
  const buf = await readFile(wav);
  const at = buf.indexOf('data');
  const pcm = buf.subarray(at + 8, at + 8 + buf.readUInt32LE(at + 4));
  await writeFile(raw, pcm);
  return pcm;
}
