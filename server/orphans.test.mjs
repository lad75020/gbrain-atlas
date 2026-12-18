import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createGBrainClient } from './gbrain.mjs';
import { listOrphans, searchOrphanTargets, validLinkSearch, createOrphanLinker } from './orphans.mjs';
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
  const matches = await searchOrphanTargets(brain, { q: 'atlas', slug: concept.slug, sourceId: 'brain' });
  assert.deepEqual(matches.pages.map(row => row.slug), [target.slug]);
  await assert.rejects(client.call('add_link'), /Tool unavailable over Atlas stdio/);
});

test('linking rejects stale selections and verifies the exact edge after success or uncertain delivery', async () => {
  const data = orphansFixture();
  const brain = brainFor(data);
  const link = createOrphanLinker(brain.call);
  const { target, concept, note, project, uncertain, cross } = data;
  const request = (page, to = target.slug) => ({ slug: page.slug, sourceId: page.source_id, targetSlug: to, requestId: randomUUID() });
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
  data.edges.push(data.edge(uncertain, target), data.edge(target, uncertain, provenance));
  assert.equal((await link({ ...lost, checkOnly: true })).body.state, 'unverified');
  data.edges.push(data.edge(uncertain, target, provenance));
  assert.equal((await link({ ...lost, checkOnly: true })).body.state, 'linked');
  assert.equal(brain.calls.filter(call => call.name === 'add_link').length, 3);
});
