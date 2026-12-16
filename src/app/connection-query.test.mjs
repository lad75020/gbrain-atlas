import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionQuery } from './connection-query.ts';

test('connection queries omit inspector content and preserve traversal options', () => {
  const page = { slug: 'projects/fixture', sourceId: 'brain', content: 'x'.repeat(46_000), tags: ['private'] };
  const options = { mode: 'descendants', direction: 'both', linkType: '' };
  assert.deepEqual(Object.fromEntries(connectionQuery(page, options)), {
    slug: page.slug, sourceId: page.sourceId, ...options,
  });
});
