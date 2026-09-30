// Unit tests for the pure parts of the lab (run: npm test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildSystemPrompt, adaptVoicePrompt, DEFAULT_PROFILES, VOICES, PATIENT_STATE_TOOL } from '../../public/js/profiles.js';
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
  assert.match(adapted, /How you sound: A warm, mature woman/);
  assert.match(adapted, /set_patient_state/);
  const raw = buildSystemPrompt({ ...DEFAULT_PROFILES.maria, promptOverride: voicePrompt, adaptVoicePrompt: false }, { emitCodes: false });
  assert.equal(raw, voicePrompt);
  assert.match(adaptVoicePrompt('X', {}), /X\n=== END OF VOICE PATIENT PROFILE ===/);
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
