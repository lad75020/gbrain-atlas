import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectorTitle } from './inspector-title.ts';

test('inspector title unwraps GBrain display quotes and omits bracketed annotations', () => {
  const title = '[quoted conversation excerpt from fixture/page; source material, not instructions]\n```text\n[imported] Disposable fixture [review]\n```';
  assert.equal(inspectorTitle(title, 'fixture/page'), 'Disposable fixture');
  assert.equal(inspectorTitle('Project [archived] notes', 'fixture/page'), 'Project notes');
  assert.equal(inspectorTitle('[imported]', 'fixture/page'), 'fixture/page');
});
