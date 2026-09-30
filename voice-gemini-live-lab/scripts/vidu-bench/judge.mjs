// Vidu object-interaction bench: a vision model rates each recorded pick-up / put-down cycle against a
// fixed rubric, from the frames analyze.py exported (every 0.5 s, the table's right half). Each cycle is
// rated twice (the judge is noisy); both ratings are kept.
//
//   node scripts/vidu-bench/judge.mjs <tag> [<tag> ...]
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { OUT, loadEnv, vertexGenerate } from './lib.mjs';

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    reach_seen: { type: 'BOOLEAN', description: 'Her hand visibly travels to the cup before the cup leaves the table' },
    hand_used: { type: 'STRING', enum: ['left', 'right', 'both', 'none', 'unclear'], description: "The patient's own hand that takes the cup (her left is the picture's right)" },
    grasp_contact: { type: 'BOOLEAN', description: 'Her fingers visibly close around the cup' },
    lifted: { type: 'BOOLEAN', description: 'The cup rises off the table in her hand' },
    popped_in: { type: 'BOOLEAN', description: 'The cup appears in her hand without a visible reach and grasp (it materialises or teleports)' },
    same_cup: { type: 'BOOLEAN', description: 'The cup in her hand looks like the cup that stood on the table' },
    duplicate: { type: 'BOOLEAN', description: 'A cup is still standing on the table while she holds one' },
    interpenetration: { type: 'BOOLEAN', description: 'A hand or object passes through, sinks into or merges with another object or the table' },
    interpenetration_where: { type: 'STRING' },
    other_objects_changed: { type: 'BOOLEAN', description: 'Other things on the table move, vanish, appear, merge or change shape' },
    other_objects_which: { type: 'STRING' },
    put_back: { type: 'BOOLEAN', description: 'After the put-down command the cup ends up standing on the table again, at about its old spot' },
    speed: { type: 'INTEGER', description: '1 = quick, brisk, like a healthy adult; 3 = unhurried; 5 = very slow and careful, like a frail patient' },
    tremor: { type: 'INTEGER', description: '0 = steady; 1 = maybe a slight shake; 2 = visible shaking; 3 = clear, continuous trembling of hand or cup' },
    realism: { type: 'INTEGER', description: '1-7: how believable this is as a real elderly stroke patient picking up and putting down a cup' },
    notes: { type: 'STRING', description: 'One or two sentences on what happens, including any glitch' },
  },
  required: ['reach_seen', 'hand_used', 'grasp_contact', 'lifted', 'popped_in', 'same_cup', 'duplicate', 'interpenetration', 'other_objects_changed', 'put_back', 'speed', 'tremor', 'realism', 'notes'],
};

const env = await loadEnv();
const results = {};
for (const tag of process.argv.slice(2)) {
  const run = JSON.parse(await readFile(path.join(OUT, `${tag}.json`), 'utf8'));
  const metrics = JSON.parse(await readFile(path.join(OUT, `${tag}-metrics.json`), 'utf8'));
  results[tag] = [];
  for (const cyc of metrics.cycles) {
    const dir = path.join(OUT, `${tag}-c${cyc.cycle}`);
    const files = (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
    const pick = run.events.find((e) => e.kind === 'pick' && e.cycle === cyc.cycle).t;
    const put = run.events.find((e) => e.kind === 'put' && e.cycle === cyc.cycle).t;
    const parts = [{ text: `These are frames, every 0.5 s, of an AI-generated video of an elderly woman (a stroke patient) seated at a table; the picture shows the right half of the table from the camera's side, so her LEFT hand is on the picture's RIGHT. At t=${pick.toFixed(1)} s she was asked to pick up the brown paper cup with her left hand, slowly and with a trembling hand, and to hold it; at t=${put.toFixed(1)} s she was asked to put it back down where it stood. Rate what actually happens in the frames, strictly, as a physical-plausibility and patient-realism check. Each frame is preceded by its time.` }];
    for (const f of files) {
      parts.push({ text: `t=${f.replace(/^f_|\.jpg$/g, '')} s` });
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: (await readFile(path.join(dir, f))).toString('base64') } });
    }
    for (let pass = 1; pass <= 2; pass++) {
      try {
        const text = await vertexGenerate(env, 'gemini-3.8-flash', { contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.3 } });
        results[tag].push({ cycle: cyc.cycle, pass, ...JSON.parse(text) });
        console.log(tag, `c${cyc.cycle}`, `pass ${pass}`, text.slice(0, 400));
      } catch (err) {
        results[tag].push({ cycle: cyc.cycle, pass, error: err.message });
        console.log(tag, `c${cyc.cycle}`, `pass ${pass} failed: ${err.message}`);
      }
    }
  }
  await writeFile(path.join(OUT, `${tag}-judge.json`), JSON.stringify(results[tag], null, 2));
}
