import test from 'node:test';
import assert from 'node:assert/strict';
import { historyTarget, recordPage, replayPage } from './inspector-history.ts';

const page = (slug, sourceId = 'local') => ({ slug, sourceId });
const historyOf = (...pages) => pages.reduce(recordPage, { entries: [], cursor: -1 });

test('history retains the ten most recent entries including the current page', () => {
  const pages = Array.from({ length: 12 }, (_, index) => page(String(index)));
  const history = historyOf(...pages);
  assert.deepEqual(history.entries, pages.slice(-10));
  assert.equal(history.cursor, 9);
});

test('reloading the current page preserves forward history and a different page branches', () => {
  const a = page('a'), b = page('b'), c = page('c');
  const original = historyOf(a, b, c);
  const backed = replayPage(original, 1, b);
  assert.equal(recordPage(backed, page('b')), backed);
  assert.deepEqual(recordPage(backed, a), { entries: [a, b, a], cursor: 2 });
  assert.deepEqual(historyOf(a, page('a')), historyOf(a));
});

test('replay requires the resolved source and slug and preserves the entries', () => {
  const local = page('shared'), other = page('shared', 'other');
  const history = historyOf(local, other);
  assert.deepEqual(historyTarget(history, -1, false), { cursor: 0, page: local });
  assert.equal(replayPage(history, 0, other), null);
  assert.equal(replayPage(history, 0, page('different')), null);
  const backed = replayPage(history, 0, local);
  assert.equal(backed.entries, history.entries);
  assert.deepEqual(historyTarget(backed, 1, false), { cursor: 1, page: other });
  assert.deepEqual(replayPage(backed, 1, other), history);
});

test('Back restores the last displayed page when the inspector has cleared', () => {
  const first = page('first');
  const history = historyOf(first);
  assert.equal(historyTarget(history, -1, false), null);
  assert.deepEqual(historyTarget(history, -1, true), { cursor: 0, page: first });
  assert.equal(historyTarget(history, 1, false), null);
  assert.equal(historyTarget(historyOf(), -1, true), null);
});
