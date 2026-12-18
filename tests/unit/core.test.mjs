// Unit tests for the pure parts of the lab (run: npm test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildSystemPrompt, adaptVoicePrompt, DEFAULT_PROFILES, SEVERITY_PRESETS, severityPreset, pacingFor, VOICES, PATIENT_STATE_TOOL, currentProfile } from '../../public/js/profiles.js';
import { TASKS, itemDirection } from '../../public/js/tasks.js';
import { sniffMp4, parseInit } from '../../public/js/video-player.js';
import { ARKIT, VISEMES, DEFAULT_EXPRESSIONS_3D, DEFAULT_TUNING_3D, CHARACTERS, canonicalMorph, expandPreset } from '../../public/js/avatar3d.js';
import { loopsFromConnections, trianglesFromConnections } from '../../public/js/face-transfer.js';

// ---- prompts and voice ---------------------------------------------------------

test('generated prompts include the expression contract, stage-direction rule and voice direction', () => {
  for (const id of ['ben', 'maria', 'custom']) {
    const prompt = buildSystemPrompt(DEFAULT_PROFILES[id], { emitCodes: true });
    assert.match(prompt, /set_patient_state/);
    assert.match(prompt, /\[Stage direction\]/);
    assert.doesNotMatch(prompt, /undefined|\$\{/);
  }
  assert.match(buildSystemPrompt(DEFAULT_PROFILES.maria), /HOW YOU SOUND[\s\S]*Mexican Spanish accent/);
  assert.doesNotMatch(buildSystemPrompt(DEFAULT_PROFILES.ben, { emitCodes: false }), /set_patient_state/);
});

test('Maria uses a female-sounding voice and Ben a male-sounding one', () => {
  const gender = Object.fromEntries(VOICES.map(([name, , g]) => [name, g]));
  assert.equal(gender[DEFAULT_PROFILES.maria.voice], 'female');
  assert.equal(gender[DEFAULT_PROFILES.ben.voice], 'male');
  assert.equal(DEFAULT_PROFILES.maria.character, 'maria');
  assert.equal(DEFAULT_PROFILES.ben.character, 'ben');
});

test('a pasted VOICE prompt is kept verbatim inside the live-voice adapter', () => {
  const voicePrompt = 'You are Maria. Respond with JSON: {"responseText": "...", "emotionCode": 0, "motionCode": 0}.';
  const adapted = buildSystemPrompt({ ...DEFAULT_PROFILES.maria, promptOverride: voicePrompt }, { emitCodes: true });
  assert.ok(adapted.includes(voicePrompt));
  assert.match(adapted, /=== VOICE PATIENT PROFILE \(verbatim\) ===/);
  assert.match(adapted, /Never read out JSON/);
  assert.match(adapted, /How you sound: A quiet, tired, sad woman/);
  assert.match(adapted, /set_patient_state/);
  const raw = buildSystemPrompt({ ...DEFAULT_PROFILES.maria, promptOverride: voicePrompt, adaptVoicePrompt: false }, { emitCodes: false });
  assert.equal(raw, voicePrompt);
  assert.match(adaptVoicePrompt('X', {}), /X\n=== END OF VOICE PATIENT PROFILE ===/);
});

test("Maria's profile: severe non-fluent aphasia, counting and perseveration from their settings, sad, distorted attempts, no held vowels, stays in character", () => {
  const m = DEFAULT_PROFILES.maria;
  assert.equal(m.aphasiaType, 'broca');
  assert.equal(m.severity, 'severe');
  assert.ok(m.version > 3, 'a version bump replaces copies saved in browsers');
  const prompt = buildSystemPrompt(m);
  assert.match(prompt, /SPECIFIC BEHAVIOURS/);
  assert.match(prompt, /HOW SEVERE IT IS \(severe\)/);
  assert.match(prompt, /one to three words/);
  assert.match(prompt, /Automatic speech: .*Never be right every time, and never wrong every time/);
  assert.match(prompt, /Perseveration: /);
  assert.match(prompt, /Brain fog/);
  assert.match(prompt, /Never hum or hold a steady vowel/);   // a held vowel is what the drone check cuts
  assert.match(prompt, /Mood: low and sad/);
  assert.match(prompt, /DISTORTED and searching/);
  assert.equal(m.voice, 'Sulafat');   // Gacrux measured 128 Hz, in the male range
  assert.deepEqual(pacingFor(m), { stretch: [1.6, 2.6], maxPauseS: 2.2 });   // her long pauses come from the pacer, not the prompt
  assert.match(prompt, /Stay Maria no matter what/);
});

test("Ben's profile: severe, sad and struggling, distorted attempts, no held vowels, stays in character", () => {
  const b = DEFAULT_PROFILES.ben;
  assert.equal(b.aphasiaType, 'broca');
  assert.ok(b.version > 2, 'a version bump replaces copies saved in browsers');
  const prompt = buildSystemPrompt(b);
  for (const re of [/SPECIFIC BEHAVIOURS/, /HOW SEVERE IT IS \(severe\)/, /Mood: low and sad/, /DISTORTED and searching/, /Never hum or hold a steady vowel/, /Stay Ben no matter what/]) assert.match(prompt, re);
  assert.equal(b.voice, 'Algenib');
  assert.deepEqual(pacingFor(b), { stretch: [1.6, 2.6], maxPauseS: 2.2 });
});

test('severity: each level acts differently, and nothing in the built-in patients is written for one level only', () => {
  const at = (p, severity) => buildSystemPrompt({ ...p, severity, ...SEVERITY_PRESETS[severity] });
  for (const p of [DEFAULT_PROFILES.maria, DEFAULT_PROFILES.ben]) {
    const [mild, moderate, severe] = ['mild', 'moderate', 'severe'].map((s) => at(p, s));
    assert.match(mild, /four to eight words/);
    assert.match(mild, /about fifteen seconds/);
    assert.match(moderate, /two to five words/);
    assert.match(severe, /one to three words/);
    assert.match(severe, /at most about eight seconds/);
    // severe keeps the wording that made the patient struggle before 16 Dec (without it the speech came out fluent)
    for (const re of [/Never brisk, never fluent/, /every sound costs work/, /long silent searching blocks/, /Never a complete, fluent sentence/, /Telegraphic: content words only/, /never in a smooth run/]) assert.match(severe, re);
    for (const text of [mild, moderate]) {
      assert.doesNotMatch(text, /one to (three|four|five) words|Never a complete|at most about eight seconds|never fluent|smooth run/, 'no severe-only rule leaks into a milder level');
    }
  }
  // a fluent aphasia gets the fluent version of the same level
  const wernicke = buildSystemPrompt({ ...DEFAULT_PROFILES.maria, aphasiaType: 'wernicke', severity: 'severe', ...severityPreset('severe', 'wernicke') });
  assert.match(wernicke, /carries little meaning/);
  assert.doesNotMatch(wernicke, /one to three words/);
  // the pauses follow the severity
  assert.ok(pacingFor({ severity: 'mild' }).maxPauseS < pacingFor({ severity: 'moderate' }).maxPauseS);
  assert.ok(pacingFor({ severity: 'moderate' }).maxPauseS < pacingFor({ severity: 'severe' }).maxPauseS);
});

test('the expression function is blocking (non-blocking + silent made the model stop speaking)', () => {
  assert.equal(PATIENT_STATE_TOOL.behavior, 'BLOCKING');
  assert.deepEqual(PATIENT_STATE_TOOL.parameters.required, ['emotionCode', 'motionCode']);
});

test('task stage directions are complete', () => {
  for (const task of TASKS) for (const item of task.items) assert.doesNotMatch(itemDirection(task, item), /undefined/);
});

// ---- 3D rig ------------------------------------------------------------------------

test('morph names from Rocketbox, ARKit GLBs and Oculus visemes are normalised', () => {
  assert.equal(canonicalMorph('blendShape1.AK_25_JawOpen'), 'jawOpen');
  assert.equal(canonicalMorph('AK_44_MouthSmileLeft'), 'mouthSmileLeft');
  assert.equal(canonicalMorph('blendShape1.AA_VI_10_aa'), 'viseme_aa');
  assert.equal(canonicalMorph('AA_VI_01_PP'), 'viseme_pp');
  assert.equal(canonicalMorph('viseme_O'), 'viseme_oh');
  assert.equal(canonicalMorph('blendShape1.AU_12_LipCornerPuller'), 'AU_12_LipCornerPuller');
  assert.equal(canonicalMorph('mouthSmileLeft'), 'mouthSmileLeft');
  assert.equal(canonicalMorph('MouthSmileLeft'), 'mouthSmileLeft');
  assert.equal(canonicalMorph('blendShape1._Neutral'), null);
  assert.equal(ARKIT.length, 52);
  assert.equal(VISEMES.length, 15);
});

test('the real Rocketbox model provides every ARKit shape, viseme and preset shape', () => {
  const raw = JSON.parse(readFileSync(new URL('./rocketbox-morphs.json', import.meta.url)));
  const names = new Set(raw.map(canonicalMorph).filter(Boolean));
  for (const k of ARKIT) assert.ok(names.has(k), `missing ARKit ${k}`);
  for (const v of VISEMES) assert.ok(names.has(`viseme_${v}`), `missing viseme ${v}`);
  for (const [family, presets] of Object.entries(DEFAULT_EXPRESSIONS_3D)) {
    for (let code = 0; code <= 9; code++) {
      assert.ok(presets[code], `${family} preset ${code} missing`);
      for (const [key, weight] of Object.entries(expandPreset(presets[code]))) {
        if (family === 'rocketbox') assert.ok(names.has(key), `rocketbox preset ${code} uses unknown shape ${key}`);
        else assert.ok(ARKIT.includes(key), `arkit preset ${code} uses non-ARKit shape ${key}`);
        assert.ok(weight > 0 && weight <= 1.5, `preset ${code} weight ${key}=${weight}`);
      }
    }
  }
});

test('expandPreset turns "*" keys into left/right pairs', () => {
  assert.deepEqual(expandPreset({ 'browDown*': 0.5, jawOpen: 0.2 }), { browDownLeft: 0.5, browDownRight: 0.5, jawOpen: 0.2 });
  assert.ok(CHARACTERS.ben.model && CHARACTERS.maria.sex === 'female');
  assert.equal(DEFAULT_TUNING_3D.emotions.rocketbox[2].AU_12_LipCornerPuller, 1.1);
});

// ---- photo → 3D geometry -----------------------------------------------------------

test('triangles and outlines are recovered from landmark connections', () => {
  // A square split into two triangles: 0-1-2 and 0-2-3
  const square = [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2]].map(([start, end]) => ({ start, end }));
  assert.deepEqual(trianglesFromConnections(square).map((t) => t.join(',')).sort(), ['0,1,2', '0,2,3']);
  const ring = [[5, 6], [6, 7], [7, 8], [8, 5]].map(([start, end]) => ({ start, end }));
  const loops = loopsFromConnections(ring);
  assert.equal(loops.length, 1);
  assert.deepEqual([...loops[0]].sort(), [5, 6, 7, 8]);
  // Two separate loops (like the outer and inner lip contours)
  const two = [...ring, ...[[1, 2], [2, 3], [3, 1]].map(([start, end]) => ({ start, end }))];
  assert.equal(loopsFromConnections(two).length, 2);
});

// ---- Live Avatar MP4 parsing ---------------------------------------------------------

const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const str = (s) => [...s].map((c) => c.charCodeAt(0));
const box = (type, ...payload) => {
  const body = payload.flat();
  return [...u32(body.length + 8), ...str(type), ...body];
};
const hdlr = (h) => box('hdlr', u32(0), u32(0), str(h), new Array(12).fill(0), [0]);
const trak = (h, entry) => box('trak', box('mdia', box('mdhd', new Array(24).fill(0)), hdlr(h), box('minf', box('stbl', box('stsd', u32(0), u32(1), entry)))));
const avc1 = box('avc1', new Array(78).fill(0), box('avcC', [1, 0x42, 0xc0, 0x1f, 0xff, 0xe1]));
const mp4a = box('mp4a', new Array(28).fill(0));

test('Live Avatar init segments are parsed (codec + whether the voice is muxed in)', () => {
  const init = new Uint8Array([...box('ftyp', str('iso5'), u32(0)), ...box('moov', trak('vide', avc1), trak('soun', mp4a))]);
  assert.equal(sniffMp4(init), 'init');
  const info = parseInit(init);
  assert.equal(info.tracks[0].codec, 'avc1.42c01f'); // the codec measured from gemini-3.8-live
  assert.equal(info.hasAudio, true);
  const fragment = new Uint8Array([...box('moof', box('mfhd', u32(0), u32(1))), ...box('mdat', [1, 2, 3])]);
  assert.equal(sniffMp4(fragment), 'fragment');
  assert.equal(parseInit(fragment), null);
  assert.equal(sniffMp4(new Uint8Array(12)), null);
});

test('Vidu table scene: the prompt lists exactly the objects on the table, and handle_object allows only those', async () => {
  const { DEFAULT_PROFILES, buildSystemPrompt, objectTool } = await import('../../public/js/profiles.js');
  const scene = [
    { name: 'paper cup', description: 'a brown paper coffee cup', where: 'on the table to your left' },
    { name: 'tissue box', description: 'a cardboard tissue box', where: 'on the table to your right' },
  ];
  const prompt = buildSystemPrompt(DEFAULT_PROFILES.maria, { scene });
  assert.match(prompt, /THE TABLE IN FRONT OF YOU/);
  assert.match(prompt, /- paper cup: a brown paper coffee cup, on the table to your left/);
  assert.match(prompt, /not on this table .* ask where it is/);
  assert.doesNotMatch(buildSystemPrompt(DEFAULT_PROFILES.maria), /THE TABLE IN FRONT OF YOU/, 'no scene, no section');
  const tool = objectTool(scene);
  assert.deepEqual(tool.parameters.properties.object.enum, ['paper cup', 'tissue box']);
  assert.equal(tool.behavior, 'BLOCKING');
});

test('an older saved or assigned Maria or Ben gets today\'s severe struggle and smile-only-at-praise mood', () => {
  for (const id of ['maria', 'ben']) {
    const old = { id, version: 1, name: 'Old name', severity: 'severe', aphasiaType: 'broca', behaviours: 'Speaks in full, fluent sentences.', voiceDirection: 'Brisk and cheerful.' };
    const p = currentProfile(old);
    assert.equal(p.version, DEFAULT_PROFILES[id].version);
    assert.equal(p.name, 'Old name');
    assert.doesNotMatch(p.behaviours, /fluent sentences/);
    const prompt = buildSystemPrompt(p);
    for (const re of [/every sound costs work/, /Never brisk, never fluent/, /MOOD \(the whole session/, /smile only when the student compliments/]) assert.match(prompt, re);
    // a current copy is kept as it is, and a milder severity chosen by the instructor keeps its own settings
    const now = { ...DEFAULT_PROFILES[id], name: 'Kept' };
    assert.equal(currentProfile(now), now);
    assert.equal(currentProfile({ ...old, severity: 'mild' }).wordFinding, severityPreset('mild', 'broca').wordFinding);
  }
});
