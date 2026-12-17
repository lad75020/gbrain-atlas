import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAllPages, loadAllLinks, parseDateRange } from './graph.mjs';

test('update dates include both UTC boundary days and a preview skips newer batches', async () => {
  const rows = [...Array.from({ length: 100 }, () => ({ updated_at: '2026-03-03T00:00:00Z' })),
    { slug: 'end', updated_at: '2026-03-02T23:59:59.999Z' },
    { slug: 'start', updated_at: '2026-03-01T00:00:00Z' },
    { slug: 'old', updated_at: '2026-02-28T23:59:59.999Z' }, { slug: 'unknown' }];
  const range = parseDateRange('2026-03-01', '2026-03-02');
  const result = await loadAllPages(async (_tool, { offset, limit }) => rows.slice(offset, offset + limit), undefined, { range, preview: true });
  assert.deepEqual(result.map(page => page.slug), ['end', 'start']);
  assert.equal(parseDateRange('2026-02-29', undefined), null);
  assert.equal(parseDateRange('2026-03-02', '2026-03-01'), null);
  assert.equal(parseDateRange(['2026-03-01'], undefined), null);
});

test('created-date filtering uses exact page timestamps, not update dates', async () => {
  const rows = [
    { slug: 'old', source_id: 'brain', updated_at: '2026-03-01T10:00:00Z' },
    { slug: 'match', source_id: 'brain', updated_at: '2026-04-04T00:00:00Z' },
    { slug: 'next', source_id: 'brain', created_at: '2026-03-02T00:00:00Z' },
  ];
  const lookups = [];
  const result = await loadAllPages(async (tool, args) => {
    if (tool === 'list_pages') {
      assert.equal(args.sort, 'slug');
      assert.equal(args.updated_after, undefined);
      return rows;
    }
    assert.equal(tool, 'get_page');
    assert.equal(args.source_id, 'brain');
    lookups.push(args.slug);
    return { slug: args.slug, source_id: 'brain', created_at: args.slug === 'match' ? '2026-03-01T00:00:00Z' : '2026-02-28T23:59:59Z' };
  }, 'note', { range: parseDateRange('2026-03-01', '2026-03-01', 'created') });
  assert.deepEqual(result.map(page => page.slug), ['match']);
  assert.deepEqual(lookups, ['old', 'match']);
  assert.equal(parseDateRange(undefined, undefined, 'invalid'), null);
});

test('loads every page across bounded GBrain batches before applying a type filter', async () => {
  const rows = Array.from({ length: 205 }, (_, n) => ({ slug: `page/${n}`, type: n % 2 ? 'project' : 'note' }));
  const calls = [];
  const pages = await loadAllPages(async (name, args) => {
    calls.push({ name, ...args });
    return rows.slice(args.offset, args.offset + args.limit);
  }, 'project');
  assert.equal(pages.length, 205);
  assert.deepEqual(calls.map(({ offset, limit, type }) => ({ offset, limit, type })), [
    { offset: 0, limit: 100, type: 'project' },
    { offset: 100, limit: 100, type: 'project' },
    { offset: 200, limit: 100, type: 'project' },
  ]);
});

test('a graph preview reads only one full page batch', async () => {
  const offsets = [];
  const pages = await loadAllPages(async (name, { limit, offset }) => {
    assert.equal(name, 'list_pages');
    offsets.push(offset);
    return offset === 0 ? Array.from({ length: limit }, (_, n) => ({ slug: `preview/${n}` })) : [];
  }, undefined, { preview: true });
  assert.equal(pages.length, 100);
  assert.deepEqual(offsets, [0]);
});

test('disconnecting a graph client stops scheduling link reads', async () => {
  const controller = new AbortController();
  const pages = Array.from({ length: 30 }, (_, n) => ({ slug: `links/${n}` }));
  let calls = 0;
  await assert.rejects(loadAllLinks(async () => {
    calls++;
    controller.abort();
    return [];
  }, pages, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('loads every link on demand and reports failed page lookups without hiding successful links', async () => {
  const pages = [{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }];
  const result = await loadAllLinks(async (_name, { slug }) => {
    if (slug === 'b') throw new Error('link lookup failed');
    return slug === 'a'
      ? [{ from_slug: 'a', to_slug: 'c', link_type: 'related_to' }, { from_slug: 'a', to_slug: 'outside', link_type: 'mentions' }]
      : [{ from_slug: 'c', to_slug: 'a', link_type: 'mentions' }];
  }, pages);
  assert.equal(result.linkErrors, 1);
  assert.deepEqual(result.links.map(link => `${link.from}:${link.to}`), ['a:c', 'c:a']);
});

const link = (from, to) => ({ from_slug: from, to_slug: to });
const graphPages = ['a', 'b', 'c'].map(slug => ({ slug }));
const truncated = rows => Object.defineProperty(rows, 'notices', { value: [{ code: 'listing_truncated' }] });

test('graph follows all link windows and accepts an empty terminal window', async () => {
  const requests = [];
  const batches = [];
  const result = await loadAllLinks(async (name, { slug, limit, cursor }) => {
    requests.push({ name, slug, limit, cursor });
    if (slug !== 'a' || cursor === 'second') return [];
    if (cursor === 'first') return [{ ...link('a', 'c'), has_more: true, next_cursor: 'second' }];
    return truncated([{ ...link('a', 'b'), next_cursor: 'first' }]);
  }, graphPages, { onBatch: batch => batches.push(batch) });
  assert.deepEqual(requests.filter(request => request.slug === 'a'), [undefined, 'first', 'second']
    .map(cursor => ({ name: 'get_links', slug: 'a', limit: 100, cursor })));
  assert.equal(result.linkErrors, 0);
  assert.deepEqual(result.links.map(({ from, to }) => [from, to]), [['a', 'b'], ['a', 'c']]);
  assert.deepEqual(batches, [result]);
});

for (const [label, windows] of Object.entries({
  'an empty truncated window': [truncated([])],
  'a missing cursor': [[{ ...link('a', 'b'), truncated: true }]],
  'an empty cursor': [[{ ...link('a', 'b'), next_cursor: '  ' }]],
  'a non-string cursor': [[{ ...link('a', 'b'), next_cursor: 1 }]],
  'a misplaced cursor': [[{ ...link('a', 'b'), next_cursor: 'next' }, link('a', 'c')]],
  'a repeating cursor': Array.from({ length: 2 }, () => [{ ...link('a', 'b'), next_cursor: 'repeat' }]),
  'a malformed subsequent window': [[{ ...link('a', 'b'), next_cursor: 'next' }], { error: 'invalid' }],
})) {
  test(`graph reports ${label} as one incomplete page`, async () => {
    let reads = 0;
    const result = await loadAllLinks(async (_name, { slug }) => {
      if (slug === 'a') return windows[reads++];
      return slug === 'b' ? [link('b', 'c')] : [];
    }, graphPages);
    assert.equal(result.linkErrors, 1);
    assert.equal(reads, windows.length);
    assert.deepEqual(result.links.map(({ from, to }) => [from, to]), [['b', 'c']]);
  });
}

test('graph cancellation during link continuation discards the batch', async () => {
  const controller = new AbortController();
  const cursors = [];
  await assert.rejects(loadAllLinks(async (_name, { cursor }) => {
    cursors.push(cursor);
    if (cursor) controller.abort();
    return [{ ...link('a', 'a'), next_cursor: cursor ? 'third' : 'second' }];
  }, [{ slug: 'a' }], { signal: controller.signal, onBatch: () => assert.fail('Unexpected batch') }), { name: 'AbortError' });
  assert.deepEqual(cursors, [undefined, 'second']);
});

test('publishes the first relationship batch before reading the rest of the graph', async () => {
  const pages = Array.from({ length: 205 }, (_, i) => ({ slug: `page/${i}` }));
  const delivered = [];
  const result = await loadAllLinks(async (name, { slug }) => {
    assert.equal(name, 'get_links');
    const index = Number(slug.split('/')[1]);
    if (index >= 100 && !delivered.length) throw new Error('first batch not delivered');
    if (index === 204) throw new Error('fixture lookup failure');
    return [{ from_slug: slug, to_slug: 'page/204' }, { from_slug: slug, to_slug: 'outside' }];
  }, pages, { onBatch: batch => delivered.push(batch) });
  assert.deepEqual(delivered.map(batch => batch.links.length), [100, 100, 4]);
  assert.deepEqual(delivered.flatMap(batch => batch.links), result.links);
  assert.equal(result.linkErrors, 1);
});

test('creation timestamp and link lookups each fan out to sixteen', async () => {
  const pages = Array.from({ length: 32 }, (_, index) => ({ slug: `page/${index}`, source_id: 'brain' }));
  const counts = { get_page: 0, get_links: 0 };
  const peaks = { ...counts };
  const call = async (name, args) => {
    if (name === 'list_pages') return pages;
    peaks[name] = Math.max(peaks[name], ++counts[name]);
    await Promise.resolve();
    counts[name]--;
    return name === 'get_links' ? [] : { ...pages.find(page => page.slug === args.slug), created_at: '2026-03-01T00:00:00Z' };
  };
  const found = await loadAllPages(call, undefined, { range: parseDateRange('2026-03-01', '2026-03-01', 'created') });
  assert.equal(found.length, 32);
  await loadAllLinks(call, found);
  assert.deepEqual(peaks, { get_page: 16, get_links: 16 });
});
