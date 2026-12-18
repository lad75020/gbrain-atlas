import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createGBrainClient } from './gbrain.mjs';
import { listOrphans, searchOrphanTargets, validLinkSearch, createOrphanLinker, readOrphanLinkTypes } from './orphans.mjs';
import { orphansFixture } from './orphans-fixture.mjs';

function brainFor({ operations }, mode = 'http') {
  const calls = [];
  return {
    calls, mode, tools: async () => new Set(Object.keys(operations).map(name => name.slice(7))),
    async call(name, args) {
      calls.push({ name, args });
      const value = await operations['gbrain_' + name](args);
      if (value === 'denied') throw new Error('private upstream text');
      return value;
    },
  };
}

test('islanded scan sorts across validated cursor windows and preserves coverage', async () => {
  const data = orphansFixture();
  const brain = brainFor(data, 'stdio');
  const list = await listOrphans(brain);
  assert.equal(list.state, 'complete');
  assert.deepEqual(list.pages.map(row => [row.slug, row.source_id]),
    [data.concept, data.note, data.cross, data.uncertain, data.project].map(row => [row.slug, row.source_id]));
  assert.equal(list.excluded, 4);
  assert.equal(list.connectorRendersExcluded, 2);
  assert.ok(brain.calls.every(({ args }) => !Object.hasOwn(args, 'include_pseudo')));
  assert.deepEqual(brain.calls.map(call => call.args.cursor), [undefined, 'orphans:2', 'orphans:4']);

  const read = data.operations.gbrain_find_orphans;
  data.operations.gbrain_find_orphans = args => args.cursor ? read({ mode: args.mode }) : read(args);
  const partial = await listOrphans(brain);
  assert.equal(partial.state, 'partial');
  assert.equal(partial.pages.length, 2);
  assert.equal(partial.total, 5);

  data.operations.gbrain_find_orphans = () => 'denied';
  const unavailable = await listOrphans(brain);
  assert.equal(unavailable.state, 'unavailable');
  assert.doesNotMatch(JSON.stringify(unavailable), /private upstream/);
  delete data.operations.gbrain_find_orphans;
  const before = brain.calls.length;
  assert.equal((await listOrphans(brain)).state, 'unavailable');
  assert.equal(brain.calls.length, before);
});

test('expanded islanded scan carries its scope through every cursor window', async () => {
  const data = orphansFixture();
  const brain = brainFor(data);
  const list = await listOrphans(brain, undefined, { includeExcluded: true });
  assert.equal(list.state, 'complete');
  assert.equal(list.total, 9);
  assert.equal(list.pages.length, 9);
  for (const page of [data.atom, data.conversation, data.render]) {
    assert.ok(list.pages.some(row => row.slug === page.slug && row.source_id === page.source_id));
  }
  assert.equal(list.pages.find(row => row.slug === data.render.slug).linkable, false);
  assert.equal(list.excluded, null);
  assert.equal(list.connectorRendersExcluded, null);
  assert.deepEqual(brain.calls.map(({ args }) => [args.include_pseudo, args.cursor]),
    [undefined, 'expanded:2', 'expanded:4', 'expanded:6', 'expanded:8'].map(cursor => [true, cursor]));

  const read = data.operations.gbrain_find_orphans;
  data.operations.gbrain_find_orphans = args => {
    const window = read(args);
    return args.cursor ? { ...window, total_orphans: window.total_orphans + 1 } : window;
  };
  const partial = await listOrphans(brain, undefined, { includeExcluded: true });
  assert.equal(partial.state, 'partial');
  assert.equal(partial.total, 9);
  assert.equal(partial.pages.length, 2);
});

test('a superseded expanded scan discards a late window and stops requesting cursors', async () => {
  const data = orphansFixture();
  const brain = brainFor(data);
  const call = brain.call;
  const controller = new AbortController();
  brain.call = async (name, args) => {
    const window = await call(name, args);
    if (args.cursor) controller.abort();
    return window;
  };
  await assert.rejects(listOrphans(brain, controller.signal, { includeExcluded: true }), { name: 'AbortError' });
  assert.equal(brain.calls.length, 2);
});

test('a normally excluded orphan can be manually linked after the same endpoint checks', async () => {
  const data = orphansFixture();
  const brain = brainFor(data);
  const link = createOrphanLinker(brain.call);
  const request = page => ({ slug: page.slug, sourceId: page.source_id, targetSlug: data.target.slug, requestId: randomUUID(), linkType: 'relates_to' });
  assert.equal((await link(request(data.inaccessible))).status, 409);
  assert.equal((await link(request(data.render))).status, 400);
  data.conversation.quarantined = true;
  assert.equal((await link(request(data.conversation))).status, 409);
  assert.equal(brain.calls.filter(call => call.name === 'add_link').length, 0);
  assert.equal((await link(request(data.atom))).body.state, 'linked');
  assert.equal(brain.calls.filter(call => call.name === 'add_link').length, 1);
});

test('target search uses literal slug substrings and excludes the source page, deleted and wrong-source rows', async () => {
  const data = orphansFixture();
  const brain = brainFor(data);
  const query = { q: 'GBRAIN-ATLAS', slug: data.concept.slug, sourceId: 'brain' };
  const lookup = await searchOrphanTargets(brain, query);
  assert.deepEqual(lookup.pages.map(page => page.slug), [data.target.slug]);
  assert.deepEqual(lookup.hiddenPrefixes, ['attachments/']);
  assert.deepEqual(brain.calls[0], { name: 'find_pages', args: { pattern: '*gbrain-atlas*', source_id: 'brain', limit: 50 } });
  assert.deepEqual((await searchOrphanTargets(brain, { ...query, slug: data.target.slug })).pages, []);
  for (const q of ['hello*', 'a?b', '[a]', 'a%20', 'a\\b', 'a b']) assert.equal(validLinkSearch({ ...query, q }), false);
  assert.equal(validLinkSearch({ ...query, q: 'projects/gbrain_atlas' }), true);
});

test('selected stdio MCP integrates catalog discovery and multipage orphan reads', async t => {
  const { operations, concept, target } = orphansFixture();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: 'orphans-fixture', version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: ['find_orphans', 'find_pages'].map(name => ({ name, inputSchema: { type: 'object' } })),
  }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    const data = operations['gbrain_' + params.name](params.arguments);
    return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
  });
  await server.connect(serverTransport);
  const client = createGBrainClient({ stdio: () => clientTransport });
  t.after(() => client.close());
  const brain = { ...client, mode: 'stdio' };
  assert.equal((await listOrphans(brain)).pages.length, 5);
  assert.equal((await listOrphans(brain, undefined, { includeExcluded: true })).pages.length, 9);
  const matches = await searchOrphanTargets(brain, { q: 'atlas', slug: concept.slug, sourceId: 'brain' });
  assert.deepEqual(matches.pages.map(row => row.slug), [target.slug]);
  await assert.rejects(client.call('add_link'), /Tool unavailable over Atlas stdio/);
});

test('linking rejects stale selections and verifies the exact edge after success or uncertain delivery', async () => {
  const data = orphansFixture();
  const brain = brainFor(data);
  const link = createOrphanLinker(brain.call);
  const { target, concept, note, project, uncertain, cross } = data;
  const request = (page, to = target.slug) => ({ slug: page.slug, sourceId: page.source_id, targetSlug: to, requestId: randomUUID(), linkType: 'relates_to' });
  const initial = await searchOrphanTargets(brain, { q: 'atlas', slug: concept.slug, sourceId: 'brain' });
  assert.equal(initial.pages[0].slug, target.slug);
  target.deleted_at = '2026-03-01';
  assert.equal((await link(request(concept, initial.pages[0].slug))).status, 409);
  delete target.deleted_at;
  assert.equal((await link(request(concept, 'projects/other-gbrain-atlas'))).status, 409);
  assert.equal((await link(request(note))).status, 409);
  assert.equal((await link(request(cross))).status, 400);

  data.edges.push(data.edge(cross, project));
  assert.equal((await link(request(project))).status, 409);
  assert.equal(brain.calls.filter(call => call.name === 'add_link').length, 0);
  assert.equal((await link(request(concept))).body.state, 'linked');

  data.edges.length = 0;
  data.writeMode('committed-but-failed');
  const received = request(concept);
  const [submitted, duplicateClick] = await Promise.all([link(received), link(received)]);
  assert.equal(submitted.body.state, 'linked');
  assert.equal(duplicateClick.body.state, 'busy');
  assert.equal((await link(request(concept))).status, 409);
  assert.equal((await link(received)).body.state, 'linked');

  data.writeMode('unverified');
  const lost = request(uncertain);
  assert.equal((await link(lost)).body.state, 'unverified');
  const provenance = brain.calls.filter(call => call.name === 'add_link').at(-1).args.link_source;
  data.edges.push(data.edge(uncertain, target), data.edge(target, uncertain, provenance, lost.linkType));
  assert.equal((await link({ ...lost, checkOnly: true })).body.state, 'unverified');
  data.edges.push(data.edge(uncertain, target, provenance, lost.linkType));
  assert.equal((await link({ ...lost, checkOnly: true })).body.state, 'linked');
  assert.equal(brain.calls.filter(call => call.name === 'add_link').length, 3);
});

test('linking only accepts the verified active pack’s exact declarations', async () => {
  const data = orphansFixture();
  const brain = brainFor(data);
  const link = createOrphanLinker(brain.call);
  const request = { slug: data.concept.slug, targetSlug: data.target.slug, sourceId: 'brain', requestId: randomUUID() };
  const types = await readOrphanLinkTypes(brain.call);
  assert.equal(types[0], 'relates_to');
  assert.ok(types.includes('mentions'));
  assert.ok(!types.includes('related_to'));
  for (const linkType of [undefined, '', 'related_to', 'Relates_to', 'relates_to\n', ' relate_to', 'founded_by']) {
    assert.equal((await link({ ...request, linkType })).status, 400);
  }
  assert.ok(brain.calls.every(call => call.name !== 'add_link'));

  const inspectPack = data.operations.gbrain_get_active_schema_pack;
  for (const override of [{ identity: 'other@1.0.0+aabbccdd' }, { link_types_count: 18 }, { degraded: true }]) {
    data.operations.gbrain_get_active_schema_pack = () => ({ ...inspectPack(), ...override });
    assert.deepEqual(await readOrphanLinkTypes(brain.call), []);
    assert.equal((await link({ ...request, linkType: 'relates_to' })).body.state, 'blocked');
  }
  assert.ok(brain.calls.every(call => call.name !== 'add_link'));
  data.operations.gbrain_get_active_schema_pack = inspectPack;
  assert.equal((await link({ ...request, linkType: 'relates_to' })).body.state, 'linked');
  assert.equal(data.edges[0].link_type, 'relates_to');
});

test('typed writes and checks share locks and require the exact type and provenance after a lost reply', async () => {
  const data = orphansFixture();
  const brain = brainFor(data);
  const link = createOrphanLinker(brain.call);
  const request = {
    slug: data.concept.slug, targetSlug: data.target.slug, sourceId: 'brain', requestId: randomUUID(), linkType: 'mentions',
  };
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  data.operations.gbrain_add_link = async args => {
    entered.resolve(args);
    await release.promise;
    data.edges.push(data.edge(data.concept, data.target, args.link_source, 'relates_to'));
    return 'denied';
  };
  // Exercise Atlas's exact match even if an upstream ignores the type selector.
  const read = data.operations.gbrain_get_links;
  data.operations.gbrain_get_links = args => read({ ...args, link_type: undefined });
  const first = link(request);
  const args = await entered.promise;
  assert.equal(args.link_type, request.linkType);
  assert.equal(args.request_id, request.requestId);
  const otherType = { ...request, linkType: 'relates_to' };
  const otherEndpoints = { ...request, slug: data.project.slug, targetSlug: data.atom.slug };
  try {
    assert.equal((await link({ ...request, checkOnly: true })).body.state, 'busy');
    assert.equal((await link(otherType)).body.state, 'busy');
    assert.equal((await link(otherEndpoints)).body.state, 'busy');
    assert.equal((await link({ ...otherEndpoints, targetSlug: request.slug, requestId: randomUUID() })).body.state, 'busy');
  } finally {
    release.resolve();
  }
  assert.equal((await first).body.state, 'unverified');
  assert.equal((await link(otherEndpoints)).body.state, 'stale');
  assert.equal((await link({ ...otherType, checkOnly: true })).body.state, 'stale');
  const restarted = createOrphanLinker(brain.call);
  assert.equal((await restarted({ ...otherType, checkOnly: true })).body.state, 'unverified');
  data.edges.push(data.edge(data.concept, data.target, 'manual', request.linkType));
  assert.equal((await link({ ...request, checkOnly: true })).body.state, 'unverified');

  data.edges.push(data.edge(data.concept, data.target, args.link_source, request.linkType));
  delete data.operations.gbrain_get_active_schema_pack;
  assert.equal((await link({ ...request, checkOnly: true })).body.state, 'linked');
  assert.equal((await restarted({ ...request, checkOnly: true })).body.state, 'linked');
  assert.equal(brain.calls.filter(call => call.name === 'add_link').length, 1);
  assert.equal(brain.calls.filter(call => call.name === 'get_links').at(-1).args.link_type, 'mentions');
});
