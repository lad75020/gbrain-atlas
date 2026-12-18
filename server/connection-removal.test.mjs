import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnectionRemover } from './connection-removal.mjs';
import { traverse } from './connections.mjs';

const page = (id, slug, type = 'project') => ({ slug, source_id: 'brain', type, revision: 'r' + id, body: 'none' });
const root = page(1, 'projects/root'), mid = page(2, 'conversations/mid', 'conversation'), leaf = page(3, 'projects/leaf');
const endpoint = ({ slug, source_id }) => ({ slug, source_id });
const row = (from, to, type = 'mentions', source = 'manual', origin = null) => ({
  from_slug: from.slug, from_source_id: from.source_id, to_slug: to.slug, to_source_id: to.source_id,
  link_type: type, link_source: source, context: '', status: 'live',
  origin_slug: origin, origin_source_id: origin ? 'brain' : null, origin_field: origin ? 'body' : null,
});
const first = row(root, mid);
const target = row(leaf, mid);
const duplicate = { ...row(leaf, mid, 'mentions', 'manual', 'fixture/history'), status: 'former' };
const otherType = row(leaf, mid, 'related');
const otherSource = row(leaf, mid, 'mentions', 'atom-provenance');
const otherPageSource = row({ ...leaf, source_id: 'other' }, { ...mid, source_id: 'other' });
const reversed = row(mid, leaf);
const selected = { from: endpoint(leaf), to: endpoint(mid), type: 'mentions', source: 'manual' };
const stdio = { transport: 'stdio', scopes: ['read', 'write'], access: { member: null, bound_by: 'none' } };

function fixture({ hidden = [], group = [target], whoami, behavior, localPage, ambiguous = false } = {}) {
  let rows = [first, ...group, otherType, otherSource, otherPageSource, reversed];
  const writes = [], reads = [], opened = [], closed = [];
  const matches = (r, edge) => r.from_slug === edge.from.slug && r.from_source_id === edge.from.source_id &&
    r.to_slug === edge.to.slug && r.to_source_id === edge.to.source_id && r.link_type === edge.type && r.link_source === edge.source;
  const read = (op, args) => {
    if (op === 'get_page') return [root, mid, leaf].find(p => p.slug === args.slug && p.source_id === args.source_id);
    reads.push(args);
    const side = op === 'get_links' ? 'from' : 'to';
    return rows.filter(r => r[side + '_slug'] === args.slug && r[side + '_source_id'] === args.source_id &&
      (args.link_type === undefined || r.link_type === args.link_type) && (args.status === 'all' || r.status === 'live'));
  };
  const write = (args, lane) => {
    writes.push({ args, lane });
    if (behavior === 'derived') return { status: 'ok', removed: 0,
      derived_from_text: [{ link_type: args.link_type, link_source: args.link_source }] };
    if (behavior === 'zero') return { status: 'ok', removed: 0 };
    if (behavior === 'regeneration') return { status: 'ok', removed: group.length };
    rows = rows.filter(r => !matches(r, selected));
    if (behavior === 'lost-reply') throw Error('Disconnected');
    return { status: 'ok', removed: group.length + (behavior === 'extra' ? 1 : 0) };
  };
  const call = async (op, args) => {
    if (op === 'whoami') return whoami ?? { transport: 'oauth', scopes: ['read', 'write'], write_source: 'brain' };
    return op === 'remove_link' ? write(args, 'http') : read(op, args);
  };
  const owner = async (op, args) => op === 'get_page' && args.slug === leaf.slug && localPage ? localPage : read(op, args);
  const stored = async edge => ({
    from_id: '3', to_id: '2', ambiguous_transitions: ambiguous,
    rows: [...rows, ...hidden].filter(r => matches(r, edge)),
  });
  const open = source => {
    opened.push(source);
    return {
      call: async (op, args) => op === 'whoami' ? stdio : op === 'remove_link' ? write(args, 'pinned') : read(op, args),
      close: async () => { closed.push(source); },
    };
  };
  return { call, owner, stored, open, rows: () => rows, writes, reads, opened, closed };
}

test('direct, reversed, multi-hop and descendant views carry the directed traversal selector without link_id', async () => {
  const { call } = fixture();
  for (const [seed, options, expected] of [
    [root, { direction: 'outgoing', depth: 1 }, [first]],
    [mid, { direction: 'incoming', depth: 1 }, [first, target, otherType, otherSource]],
    [root, { direction: 'both', depth: 2 }, [first, target, otherType, otherSource]],
    [root, { direction: 'both', depth: Infinity, descendants: true, linkType: 'mentions' }, [first]],
  ]) {
    const { nodes } = await traverse(call, seed, { ...options, removal: true });
    assert.deepEqual(nodes.map(node => node.removal), expected.map(r => ({
      from: { slug: r.from_slug, source_id: r.from_source_id }, to: { slug: r.to_slug, source_id: r.to_source_id },
      type: r.link_type, source: r.link_source,
    })));
  }
  const provenance = row(mid, leaf, 'derived', 'atom-provenance');
  const descendants = await traverse((op, args) => op === 'get_links' && args.slug === mid.slug
    ? [provenance] : call(op, args), root, { direction: 'both', depth: Infinity, descendants: true, removal: true });
  assert.deepEqual(descendants.nodes.map(node => [node.depth, node.removal.source]), [[1, 'manual'], [2, 'atom-provenance']]);
});

test('same-selector origins share a removal action, and unsupported selectors stay visible', async () => {
  const data = [
    first, row(root, mid, 'mentions', 'manual', 'fixture/other-origin'),
    row(root, leaf, '', 'atlas-test'),
    row(root, { ...leaf, slug: 'fixture/no-provenance' }, 'mentions', null),
    row(root, { ...leaf, source_id: 'other' }),
  ];
  const { nodes } = await traverse(async op => op === 'get_page' ? root : data, root,
    { direction: 'outgoing', depth: 1, removal: true });
  assert.equal(nodes.length, 4);
  assert.ok(nodes[0].removal);
  assert.ok(nodes.slice(1).every(node => !node.removal));
});

test('confirmed group includes historical and distinct origins, and preserves sibling types, sources and direction', async () => {
  const f = fixture({ group: [target, duplicate] });
  const remove = createConnectionRemover(f.call, f.owner, f.stored);
  assert.equal((await remove({ edge: selected, confirmed: true })).body.state, 'removed');
  const [{ args: { request_id, ...args }, lane }] = f.writes;
  assert.equal(lane, 'http');
  assert.match(request_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(args, { from: leaf.slug, to: mid.slug, link_type: 'mentions', link_source: 'manual' });
  assert.deepEqual(f.rows(), [first, otherType, otherSource, otherPageSource, reversed]);
  assert.ok(f.reads.every(args => args.status === 'all'));
  assert.equal((await remove({ edge: selected, confirmed: true })).status, 409);
  assert.equal(f.writes.length, 1);
});

test('confirmation, exact selectors, matching endpoints and full raw coverage are required', async () => {
  for (const [options, edge, confirmed] of [
    [{}, selected, false],
    [{}, { ...selected, source: '' }, true],
    [{}, { ...selected, source: null }, true],
    [{}, { ...selected, type: '', source: 'atlas-test' }, true],
    [{}, { ...selected, type: ' ' }, true],
    [{}, { ...selected, type: undefined }, true],
    [{}, { ...selected, to: { ...selected.to, slug: 'Projects/Mixed' } }, true],
    [{}, { ...selected, to: { ...selected.to, source_id: 'other' } }, true],
    [{ whoami: { transport: 'oauth', scopes: ['write'], write_source: 'default' } }, selected, true],
    [{ localPage: { ...leaf, revision: 'different' } }, selected, true],
    [{ ambiguous: true }, selected, true],
    [{ hidden: [duplicate] }, selected, true],
  ]) {
    const f = fixture(options);
    assert.equal((await createConnectionRemover(f.call, f.owner, f.stored)({ edge, confirmed })).body.state, 'blocked');
    assert.deepEqual(f.writes, []);
  }
});

test('stdio uses only a separately pinned session and fails closed if binding or access cannot be established', async () => {
  const f = fixture({ whoami: stdio });
  assert.equal((await createConnectionRemover(f.call, f.owner, f.stored)({ edge: selected, confirmed: true })).status, 503);
  assert.equal((await createConnectionRemover(f.call, f.owner, f.stored, f.open)({ edge: selected, confirmed: true })).status, 200);
  assert.deepEqual(f.opened, ['brain']);
  assert.deepEqual(f.closed, ['brain']);
  assert.deepEqual(f.writes.map(write => write.lane), ['pinned']);
  const bound = fixture({ whoami: { ...stdio, access: { member: 'member', bound_by: 'stdio_config' } } });
  assert.equal((await createConnectionRemover(bound.call, bound.owner, bound.stored, bound.open)({
    edge: selected, confirmed: true,
  })).status, 503);
  assert.deepEqual(bound.opened, []);
});

test('incomplete pagination blocks a write and complete pagination checks every origin', async () => {
  for (const truncated of [true, false]) {
    const f = fixture({ group: [target, duplicate] });
    const call = async (op, args) => {
      if (op !== 'get_links') return f.call(op, args);
      const data = (await f.call(op, args)).filter(r => r.link_source === 'manual');
      if (data.length < 2) return data;
      if (args.cursor) return [data[1]];
      return [{ ...data[0], truncated: true, ...(truncated ? {} : { next_cursor: 'fixture-next' }) }];
    };
    assert.equal((await createConnectionRemover(call, f.owner, f.stored)({ edge: selected, confirmed: true })).status,
      truncated ? 409 : 200);
  }
});

test('requires a matching receipt and empty readback, and surfaces text-derived refusals', async () => {
  for (const behavior of ['zero', 'extra', 'regeneration', 'lost-reply', 'derived']) {
    const f = fixture({ behavior });
    const response = await createConnectionRemover(f.call, f.owner, f.stored)({ edge: selected, confirmed: true });
    if (behavior === 'derived') assert.match(response.body.message, /derived from the page text/);
    else assert.equal(response.body.state, 'unverified');
    assert.equal(f.writes.length, 1);
  }
});
