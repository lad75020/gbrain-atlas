import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activityRange, pageActivity } from './activity.mjs';

const from = '2026-02-28';
const through = '2026-03-02';

test('activity requires valid inclusive UTC dates and caps the range', () => {
  assert.equal(activityRange(undefined, through), null);
  assert.equal(activityRange(from, '2026-02-30'), null);
  assert.equal(activityRange(through, from), null);
  assert.equal(activityRange(from, through, 'unknown'), null);
  assert.equal(activityRange('2024-01-01', '2025-01-01'), null);
  assert.ok(activityRange('2024-01-01', '2024-12-31'));
});

test('activity buckets creation and latest-update dates separately across sources', async () => {
  const a = { slug: 'same', source_id: 'a', type: 'note', created_at: '2026-02-28T23:59:59Z', updated_at: '2026-03-02T23:59:59Z' };
  const b = { slug: 'same', source_id: 'b', type: 'project', updated_at: '2026-03-02T00:00:00Z' };
  const outside = { ...a, slug: 'outside', created_at: '2026-02-27T23:59:59Z', updated_at: '2026-03-03T00:00:00Z' };
  const calls = [];
  const call = async (op, args) => {
    calls.push(op);
    if (op === 'list_pages') return [a, b, a, outside];
    assert.equal(op, 'get_page');
    assert.equal(args.source_id, 'b');
    return { ...b, created_at: '2026-02-28T23:00:00Z' };
  };
  const counts = [{ type: 'note', count: 1 }, { type: 'project', count: 1 }];
  const updated = await pageActivity(call, activityRange(from, through));
  assert.deepEqual(calls, ['list_pages']);
  assert.deepEqual(updated.days, [{ date: from, counts: [] }, { date: '2026-03-01', counts: [] }, { date: through, counts }]);
  const created = await pageActivity(call, activityRange(from, through, 'created'));
  assert.deepEqual(calls, ['list_pages', 'list_pages', 'get_page']);
  assert.deepEqual(created.days, [{ date: from, counts }, { date: '2026-03-01', counts: [] }, { date: through, counts: [] }]);
});
