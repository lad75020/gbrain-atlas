import test from 'node:test';
import assert from 'node:assert/strict';
import { addTrashLinkCounts, listTrash, trashPageSize } from './page-recovery.mjs';

const page = (i, deleted_at = null) => ({ slug: `notes/note-${i}`, source_id: 'brain', deleted_at });

test('Trash skips live-only windows and ranks buried deletions by when they went to Trash', async () => {
  const rows = Array.from({ length: 17 * trashPageSize }, (_, i) => page(i));
  rows[trashPageSize] = page(100, '2026-12-15T20:00:00Z');
  rows.push(page(rows.length, '2026-12-16T18:26:27Z'));
  const offsets = [];
  const result = await listTrash(async (op, args) => {
    assert.equal(op, 'list_pages');
    assert.equal(args.include_deleted, true);
    offsets.push(args.offset);
    return rows.slice(args.offset, args.offset + args.limit);
  }, 0);
  assert.deepEqual(result.items.map(item => item.slug), ['notes/note-1700', 'notes/note-100']);
  assert.equal(result.nextOffset, null);
  assert.equal(offsets.length, 18);
});

test('Trash preserves the continuation when a bounded scan is incomplete', async () => {
  const rows = Array.from({ length: trashPageSize }, (_, i) => page(i));
  const result = await listTrash(async () => rows, 0, { maxWindows: 2 });
  assert.deepEqual(result, { items: [], nextOffset: 2 * trashPageSize });
});

test('Trash attaches counts only to exact listed deletion identities; zero differs from unavailable', async () => {
  const deletedAt = '2026-12-16T18:26:27.000Z';
  const items = ['brain', 'other', 'missing'].map(sourceId => ({ slug: 'notes/same', sourceId, deletedAt }));
  await addTrashLinkCounts(items, async targets => {
    assert.deepEqual(targets, items.map(({ slug, sourceId }, ordinal) => ({ ordinal, slug, source: sourceId, deleted: deletedAt })));
    return [{ ordinal: 1, count: 7 }, { ordinal: 0, count: 0 }];
  });
  assert.deepEqual(items.map(item => item.linkCount), [0, 7, undefined]);
  await addTrashLinkCounts(items, async () => [{ ordinal: 2, count: 2 }, { ordinal: 99, count: 1 }]);
  assert.equal(items[2].linkCount, undefined);
  await addTrashLinkCounts(items, async () => { throw new Error('offline'); });
  assert.equal(items[2].linkCount, undefined);
});
