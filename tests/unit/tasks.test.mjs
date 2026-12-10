// The task items and the Hint cues: the shared VOICE scripts (object naming "shirt", sentence completion
// "umbrella") come first with their own wording, and Hint reveals meaning → first sound → model, one at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TASKS, CUES, itemCues, itemDirection } from '../../public/js/tasks.js';

const task = (id) => TASKS.find((t) => t.id === id);

test('the shared scripts are the first item of their tasks', () => {
  const shirt = task('naming').items[0];
  assert.equal(shirt.target, 'shirt');
  assert.equal(shirt.emoji, '👕');
  const umbrella = task('completion').items[0];
  assert.equal(umbrella.stem, 'When it rains, you use an…');
  assert.equal(umbrella.target, 'umbrella');
  assert.equal(task('completion').items.filter((i) => i.target === 'umbrella').length, 1, 'one umbrella sentence, the shared one');
  assert.match(itemDirection(task('completion'), umbrella), /The clinician will say: "When it rains, you use an…" The target word is "umbrella"/);
});

test('Hint order: meaning, then first sound, then model, in the scripts\' own words', () => {
  assert.deepEqual(itemCues(task('naming').items[0]).map((c) => [c.type, c.label, c.text]), [
    ['semantic', 'Meaning', 'It is what you wear on your upper body.'],
    ['phonemic', 'First sound', 'It starts with “Sh” like “shoe”.'],
    ['repetition', 'Model', 'Say “shirt”.'],
  ]);
  assert.deepEqual(itemCues(task('completion').items[0]).map((c) => c.text), [
    'It keeps you dry in the rain. You hold it above your head.',
    'It starts with “um…”.',
    'Say “umbrella”.',
  ]);
});

test('every other item still gets its cues in that order, and every cue type is a loggable cue', () => {
  const ids = new Set(CUES.map((c) => c.id));
  for (const t of TASKS.filter((x) => ['naming', 'completion', 'responsive'].includes(x.kind))) {
    for (const item of t.items) {
      const cues = itemCues(item);
      assert.ok(cues.length >= 2, `${t.id}/${item.id}`);
      assert.deepEqual(cues.map((c) => c.type), item.semantic ? ['semantic', 'phonemic', 'repetition'] : ['phonemic', 'repetition'], `${t.id}/${item.id}`);
      for (const c of cues) assert.ok(ids.has(c.type), `${c.type} is a CUES id`);
      assert.ok(cues.every((c) => c.text && !/undefined/.test(c.text)), `${t.id}/${item.id}: ${cues.map((c) => c.text).join(' | ')}`);
    }
  }
  assert.equal(itemCues({ target: 'key', semantic: 'You use it to open a door', phonemic: '/k/' })[0].text, 'You use it to open a door.');
  assert.equal(itemCues({ target: 'key', phonemic: '/k/' })[0].text, 'It starts with /k/…');
  assert.equal(itemCues({ target: 'clock (or watch)' }).at(-1).text, 'Say “clock”.');
});
