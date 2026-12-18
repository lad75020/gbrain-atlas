import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { asLink, asPage, createGBrainClient, mapLimited } from './gbrain.mjs';
import { loadAllLinks } from './graph.mjs';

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

test('link truncation notices and ranked query diagnostics survive the MCP decoder', async t => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } });
  const notices = [{ code: 'listing_truncated', kind: 'info' }];
  const linkRows = [{ from_slug: 'a', to_slug: 'b', next_cursor: 'fixture:1' }];
  const searchRows = [{ slug: 'b', score: 0.90, explain: { cosine: 0.68 } }];
  const diagnostics = ['[gbrain search]\nRanking', '[gbrain dates]\nNo filter', '[gbrain degraded: held_files]\nHeld'];
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => ({
    content: (params.name === 'query' ? [JSON.stringify(searchRows), ...diagnostics]
      : [JSON.stringify(linkRows), '[gbrain notice listing_truncated kind=info]\nMore links'])
      .map(text => ({ type: 'text', text })),
    ...(params.name !== 'query' && { _meta: { gbrain_notices: notices } }),
  }));
  await server.connect(serverTransport);
  const client = createGBrainClient({ stdio: () => clientTransport });
  t.after(() => client.close());
  for (const name of ['get_links', 'get_backlinks']) {
    const rows = await client.call(name, {}, { strict: true });
    assert.deepEqual(rows, linkRows);
    assert.deepEqual(rows.notices, notices);
  }
  assert.deepEqual(await client.call('query', {}, { strict: true }), { rows: searchRows, diagnostics, notices: [] });
});

test('graph reports truncation carried only in native MCP text', async t => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(CallToolRequestSchema, () => ({
    content: ['[]', '[gbrain notice listing_truncated kind=info]\nMore edges.'].map(text => ({ type: 'text', text })),
  }));
  await server.connect(serverTransport);
  const client = createGBrainClient({ stdio: () => clientTransport });
  t.after(() => client.close());
  assert.deepEqual(await loadAllLinks(client.call, [{ slug: 'fixture' }]), { links: [], linkErrors: 1 });
});

test('native evidence reads preserve domain scan truncation and reject incomplete envelopes', async t => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } });
  const conflicts = { protocol_version: 1, slug: 'fixture/page', found: true, conflicts: [], truncated: true };
  const names = [];
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    names.push(params.name);
    const value = params.name === 'find_conflicts' ? conflicts : { contradictions: [], total_visible: 0 };
    return {
      structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }],
      ...(params.arguments?.partial && { _meta: { truncated: true } }),
    };
  });
  await server.connect(serverTransport);
  const client = createGBrainClient({ stdio: () => clientTransport });
  t.after(() => client.close());
  const options = { strict: true, toolEnvelope: true };
  assert.deepEqual(await client.call('find_conflicts', {}, options), conflicts);
  assert.deepEqual(await client.call('find_contradictions', {}, options), { contradictions: [], total_visible: 0 });
  await assert.rejects(client.call('find_conflicts', { partial: true }, options), /Incomplete GBrain response/);
  await assert.rejects(client.call('learned_undo', {}, options), /Tool unavailable over Atlas stdio/);
  assert.deepEqual(names, ['find_conflicts', 'find_contradictions', 'find_conflicts']);
});
