import test from 'node:test';
import assert from 'node:assert/strict';
import { createNodeColors } from './node-colors.ts';

test('known and custom page types each get a distinct color', () => {
  const types = ['person', 'company', 'project', 'concept', 'meeting', 'note', 'linked',
    'page', 'custom-one', 'custom-two', '__proto__', ...Array.from({ length: 60 }, (_, i) => `type-${i}`)];
  const colors = createNodeColors();
  colors.register(types);
  assert.equal(new Set(types.map(colors.get)).size, types.length);
});

test('new batches and partial registrations do not recolor previously seen types', () => {
  const colors = createNodeColors();
  colors.register(['custom-beta', 'concept']);
  const beta = colors.get('custom-beta');
  const concept = colors.get('concept');
  colors.register(['custom-alpha', 'page', 'custom-beta']);
  colors.register(['custom-alpha']);
  assert.equal(colors.get('custom-beta'), beta);
  assert.equal(colors.get('concept'), concept);
  assert.notEqual(colors.get('custom-alpha'), beta);
});

test('page order inside a batch does not affect assigned colors', () => {
  const a = createNodeColors();
  const b = createNodeColors();
  a.register(['custom-b', 'custom-a']);
  b.register(['custom-a', 'custom-b']);
  assert.equal(a.get('custom-a'), b.get('custom-a'));
  assert.equal(a.get('custom-b'), b.get('custom-b'));
});
