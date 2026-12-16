import test from 'node:test';
import assert from 'node:assert/strict';
import { deletionPlan, deleteExclusivePages } from './page-deletion.mjs';

const page = slug => ({ slug, source_id: 'brain', revision: 'v1', title: slug });
const root = { slug: 'root', source_id: 'brain' };
const edge = (from, to, source = 'brain') => ({ from_slug: from, from_source_id: 'brain', to_slug: to, to_source_id: source });

function fixture() {
  const pages = new Map(['root', 'alpha', 'beta'].map(slug => [slug, page(slug)]));
  const edges = [edge('alpha', 'root'), edge('root', 'beta'), edge('alpha', 'root')];
  const writes = [];
  const read = async (op, args) => {
    if (op === 'get_page') return args.slug === 'private-peer' ? { ...page(args.slug), source_id: 'other' } : pages.get(args.slug);
    return edges.filter(row => row[op === 'get_links' ? 'from_slug' : 'to_slug'] === args.slug);
  };
  const call = async (op, args) => {
    if (op === 'get_page') return pages.get(args.slug);
    assert.equal(op, 'delete_page');
    const data = pages.get(args.slug);
    assert.equal(args.purge, false);
    assert.equal(args.expected_revision, data.revision);
    writes.push(args.slug);
    data.deleted_at = '2026-03-01T10:00:00Z';
    return { status: 'committed' };
  };
  return { pages, edges, writes, read, call };
}

test('changing a link after preview rejects the entire selection before any write', async () => {
  const { call, read, edges, writes } = fixture();
  const preview = await deletionPlan(call, read, root, 'v1');
  assert.deepEqual(preview.children.map(x => x.slug), ['alpha', 'beta']);
  edges.push(edge('alpha', 'private-peer', 'other'));
  assert.equal(await deleteExclusivePages(call, read, root, 'v1', preview.confirmation), null);
  assert.deepEqual(writes, []);
});

test('stops the batch if a later child becomes shared while earlier deletions run', async () => {
  const { call, read, pages, edges, writes } = fixture();
  pages.set('other-page', page('other-page'));
  const preview = await deletionPlan(call, read, root, 'v1');
  const result = await deleteExclusivePages(async (op, args) => {
    const response = await call(op, args);
    if (op === 'delete_page' && args.slug === 'alpha') edges.push(edge('beta', 'other-page'));
    return response;
  }, read, root, 'v1', preview.confirmation);
  assert.deepEqual(result, { state: 'changed', deleted: [{ slug: 'alpha', sourceId: 'brain' }] });
  assert.deepEqual(writes, ['alpha']);
});

test('rejects truncated or mismatched relationship evidence and differing owner revision', async () => {
  const { call, read, writes } = fixture();
  for (const bad of [
    async (op, args) => op === 'get_links' ? [{ ...edge(args.slug, 'unknown'), truncated: true }] : read(op, args),
    async (op, args) => op === 'get_backlinks' ? [edge('beta', 'wrong')] : read(op, args),
    async (op, args) => op === 'get_page' ? { ...page(args.slug), revision: 'other' } : read(op, args),
  ]) await assert.rejects(deletionPlan(call, bad, root, 'v1'));
  assert.deepEqual(writes, []);
});

test('follows three levels and stops when an ancestor acquires a second parent', async () => {
  const { call, read, pages, edges, writes } = fixture();
  const derived = (from, to) => ({ ...edge(from, to), link_source: 'atom-provenance' });
  pages.get('root').type = 'project';
  pages.get('alpha').type = 'conversation';
  pages.get('beta').type = 'atom';
  pages.set('detail', { ...page('detail'), type: 'atom' });
  pages.set('other-project', { ...page('other-project'), type: 'project' });
  edges.splice(0, edges.length, edge('alpha', 'root'), derived('alpha', 'beta'), derived('beta', 'detail'));
  const preview = await deletionPlan(call, read, root, 'v1');
  assert.deepEqual(preview.children.map(x => [x.slug, x.depth]), [['alpha', 1], ['beta', 2], ['detail', 3]]);
  const result = await deleteExclusivePages(async (op, args) => {
    const response = await call(op, args);
    if (op === 'delete_page' && args.slug === 'detail') edges.push(edge('other-project', 'alpha'));
    return response;
  }, read, root, 'v1', preview.confirmation);
  assert.deepEqual(result, { state: 'changed', deleted: [{ slug: 'detail', sourceId: 'brain' }] });
  assert.deepEqual(writes, ['detail']);
});

test('follows link pagination and refuses an over-limit list without offering a partial preview', async () => {
  const { call, read, pages, edges } = fixture();
  pages.get('root').type = 'project';
  edges.length = 0;
  const add = count => {
    while (edges.length < count) {
      const slug = `conv-${edges.length}`;
      pages.set(slug, { ...page(slug), type: 'conversation' });
      edges.push(edge(slug, 'root'));
    }
  };
  const paged = async (op, args) => {
    const rows = await read(op, args);
    if (!Array.isArray(rows) || rows.length < args.limit) return rows;
    const offset = Number(args.cursor ?? 0);
    const window = rows.slice(offset, offset + args.limit);
    if (rows.length > offset + window.length) window[window.length - 1] = { ...window.at(-1), truncated: true, next_cursor: String(offset + window.length) };
    return window;
  };
  add(105);
  const preview = await deletionPlan(call, paged, root, 'v1');
  assert.deepEqual(new Set(preview.children.map(row => row.slug)), new Set(edges.map(row => row.from_slug)));
  add(251);
  await assert.rejects(deletionPlan(call, paged, root, 'v1'), /Too many descendants/);
});
