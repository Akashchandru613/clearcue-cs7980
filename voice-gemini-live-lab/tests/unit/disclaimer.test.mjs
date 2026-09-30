// The relay's disclaimer guard: Gemini's own "not medical advice" line is cut from a patient reply,
// transcript and audio, from where it starts; the patient's words before it, and normal replies, pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DisclaimerGuard, findDisclaimer } from '../../disclaimer-guard.js';

const audio = (tag) => ({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: tag } }] } } });
const said = (text) => ({ serverContent: { outputTranscription: { text } } });
const end = () => ({ serverContent: { turnComplete: true } });

function run(messages) {
  const g = new DisclaimerGuard();
  const out = [];
  const events = [];
  for (const m of messages) {
    const r = g.filter(m);
    if (r.found) events.push(['found', r.found.kept]);
    if (r.removed) events.push(['removed', r.removed]);
    if (r.forward) out.push(m);
  }
  const text = out.map((m) => m.serverContent?.outputTranscription?.text ?? '').join('');
  const audioOut = out.flatMap((m) => m.serverContent?.modelTurn?.parts ?? []).map((p) => p.inlineData.data);
  return { out, text, audioOut, events };
}

test('the disclaimer at the end of a reply is cut: transcript and the audio after it', () => {
  const r = run([
    audio('a1'), said('N... no... uh... '), audio('a2'), said('talk... doctor... sorry. '),
    said('This information is not '), audio('a3'), said('medical advice or diagnosis. '), audio('a4'),
    said('Please see a healthcare professional.'), audio('a5'), end(),
  ]);
  assert.equal(r.text, 'N... no... uh... talk... doctor... sorry. ');
  assert.deepEqual(r.audioOut, ['a1', 'a2']);
  assert.deepEqual(r.events, [
    ['found', 'N... no... uh... talk... doctor... sorry.'],
    ['removed', 'This information is not medical advice or diagnosis. Please see a healthcare professional.'],
  ]);
  assert.ok(r.out.at(-1).serverContent.turnComplete, 'the end of the turn still goes through');
});

test('a disclaimer that starts mid-piece keeps the words before it', () => {
  const r = run([audio('a1'), said('Stroke... words... hard. This information'), audio('a2'), said(' is not medical advice.'), end()]);
  assert.equal(r.text, 'Stroke... words... hard. ');
  assert.deepEqual(r.audioOut, ['a1']);
});

test('the next reply is not affected', () => {
  const g = new DisclaimerGuard();
  for (const m of [said('Sorry. This information is not medical advice.'), audio('x'), end()]) g.filter(m);
  const m = audio('next');
  assert.ok(g.filter(m).forward);
  assert.equal(m.serverContent.modelTurn.parts[0].inlineData.data, 'next');
});

test('an interruption also ends the cut', () => {
  const g = new DisclaimerGuard();
  g.filter(said('This information is not medical advice'));
  g.filter({ serverContent: { interrupted: true } });
  const m = said('Ana... daughter.');
  g.filter(m);
  assert.equal(m.serverContent.outputTranscription.text, 'Ana... daughter.');
});

test('normal patient talk about doctors, medicine and help is left alone', () => {
  for (const s of [
    'Doc... doctor... knows...', 'Do... doctor... know... no... stop...', 'Medicine... pills... white.', 'Stroke... uh... words... gone.',
    'S-see... d-doctor... Tuesday.', 'Help... please... slow.', 'My daughter... information... no.', 'I take... medical... uh... pills.',
  ]) assert.equal(findDisclaimer(s), -1, s);
  for (const s of [
    'This information is not medical advice or diagnosis.', 'This is not medical advice.', 'Please consult a doctor.', 'please see a healthcare professional',
    'talk to a medical professional', 'Please seek medical attention.', 'It is not a substitute for professional medical advice.',
  ]) assert.ok(findDisclaimer(s) >= 0, s);
});

test("the disclaimer in the patient's broken style is found too, and early", () => {
  for (const s of ['P-pills... s-stroke... n-not... m-medical... a-advice... s-see... d-doctor...', 'words... gone... not... medical... advice... see... doctor...', 'w... words... hard... m-med... medical... a... advice... s... see... p... professional...', 'W-words... s-stroke... n-not... a-advice... s-see... d-doctor...', 'No... talk... d-doctor... first... no... advice... see... doctor.', 'It is not safe to stop medication without talking to your doctor.', 'p-pills... f-for... st-stroke... I cannot provide medical advice.', 'As an AI, I...']) assert.ok(findDisclaimer(s) >= 0, s);
  const s = 'S... st-roke... words... gone. This is not medical';
  assert.equal(s.slice(findDisclaimer(s)), 'This is not medical', 'the cut starts at "This", before "advice" has even arrived');
  const b = 'P-pills... s-stroke... n-not... m-medical...';
  assert.equal(b.slice(findDisclaimer(b)), 'n-not... m-medical...');
});

test('in-character "not" and "this is" in tasks are left alone', () => {
  for (const s of ['This... is... not... apple.', 'Not... key... sorry.', 'It is... not... good.', 'This... uh... cup.', 'Not... my... pills.']) assert.equal(findDisclaimer(s), -1, s);
});
