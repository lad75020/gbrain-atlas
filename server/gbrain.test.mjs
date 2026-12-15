import test from 'node:test';
import assert from 'node:assert/strict';
import { asLink, asPage, mapLimited } from './gbrain.mjs';

test('page and link adapters preserve graph identifiers', () => {
  assert.deepEqual(asPage({ slug: 'a/b', title: 'B', type: 'concept', source_id: 'brain', created_at: '2025-12-01', updated_at: '2026-01-01' }), {
    slug: 'a/b', sourceId: 'brain', title: 'B', type: 'concept', createdAt: '2025-12-01', updatedAt: '2026-01-01', tags: [], content: '', timeline: '',
  });
  assert.deepEqual(asLink({ from_slug: 'a', to_slug: 'b', link_type: 'mentions' }), { from: 'a', to: 'b', type: 'mentions', source: '' });
});

test('bounded mapper preserves input order', async () => {
  const result = await mapLimited([4, 1, 3], 2, async n => { await new Promise(resolve => setTimeout(resolve, n)); return n * 2; });
  assert.deepEqual(result, [8, 2, 6]);
});
