import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createGBrainClient } from './gbrain.mjs';
import { scanLiteral, semanticSearch } from './search.mjs';

const hit = (slug, source_id = 'brain') => ({
  slug, source_id, title: slug, type: 'note', matching_chunks: 1, snippets: [{ text: 'a literal phrase' }],
});
const scan = (matches, patch = {}) => ({
  matches, complete: true, incomplete_reasons: [], resume_after: null,
  pages_scanned: 10, unreadable: { total: 0 }, excluded_slug_prefixes: ['system/'], ...patch,
});
const next = (matches, resume_after = 10) => scan(matches, {
  complete: false, incomplete_reasons: ['deadline'], resume_after,
});
const blocks = (...items) => ({
  content: items.map(item => ({ type: 'text', text: typeof item === 'string' ? item : JSON.stringify(item) })),
});
const ranked = [
  hit('z'), { result_type: 'fact', slug: 'facts/42', source_id: 'brain', page_id: 0 },
  { title: 'Sidebar' }, { ...hit('a', 'other'), chunk_text: 'Related words' },
];

test('stdio allows ranked and literal reads and preserves the exact scan notice', async t => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    if (params.name === 'query') {
      assert.equal(params.arguments.expand, false);
      return blocks(ranked, '[gbrain search]\nRanked');
    }
    assert.equal(params.name, 'search_exact');
    return blocks(scan([hit('z')]), '[gbrain degraded: held_files]');
  });
  await server.connect(serverTransport);
  const client = createGBrainClient({ stdio: () => clientTransport });
  t.after(() => client.close());
  assert.deepEqual((await semanticSearch(client.call, 'meaning')).results.map(row => row.slug), ['z', 'a']);
  assert.deepEqual(await client.call('search_exact', { phrase: 'literal phrase' }), {
    scan: scan([hit('z')]), degraded: true,
  });
});

test('Atlas WebSocket keeps basic search compatible and streams literal batches through completion', { timeout: 10_000 }, async t => {
  const calls = [];
  const first = Array.from({ length: 41 }, (_, i) => hit('page/' + i));
  const upstream = createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(405).end();
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const { id, method, params } = JSON.parse(Buffer.concat(body));
    if (id === undefined) return res.writeHead(202).end();
    let result;
    if (method === 'initialize') {
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
    } else {
      calls.push(params);
      switch (params.name) {
        case 'gbrain_search': result = blocks([ranked[0]]); break;
        case 'gbrain_query': result = blocks(ranked); break;
        case 'gbrain_search_exact':
          result = params.arguments.after === undefined
            ? blocks(JSON.stringify(next(first)) + '\n[gbrain degraded: scan_deadline] Partial scan window')
            : blocks(scan([first[0], hit(first[0].slug, 'other')]));
          break;
        default: throw new Error('Unexpected tool ' + params.name);
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  upstream.listen(0, '127.0.0.1');
  t.after(() => upstream.close());
  await once(upstream, 'listening');
  const directory = await mkdtemp(join(tmpdir(), 'atlas-search-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const atlas = spawn(process.execPath, ['server/index.mjs'], {
    env: {
      ...process.env, PORT: '0', GBRAIN_MCP_URL: `http://127.0.0.1:${upstream.address().port}/mcp`,
      ATLAS_SETTINGS_PATH: join(directory, 'settings.json'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => { if (atlas.exitCode === null) { atlas.kill(); await once(atlas, 'exit'); } });
  const [startup] = await once(atlas.stdout, 'data');
  const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/api/ws', { origin });
  t.after(() => ws.terminate());
  await once(ws, 'open');

  function request(op, query) {
    const frames = [];
    const id = op.replaceAll('.', '_');
    return new Promise((resolve, reject) => {
      const receive = data => {
        try {
          const frame = JSON.parse(data);
          assert.equal(frame.id, id);
          frames.push(frame);
          if (frame.type !== 'result') return;
          ws.off('message', receive);
          assert.equal(frame.status, 200);
          resolve(frames);
        } catch (error) {
          ws.off('message', receive);
          reject(error);
        }
      };
      ws.on('message', receive);
      ws.send(JSON.stringify({ type: 'call', id, op, query }));
    });
  }

  assert.deepEqual((await request('search', { q: 'a phrase' }))[0].data, { results: [ranked[0]] });
  const [semantic] = await request('search', { q: 'related ideas', mode: 'semantic' });
  assert.deepEqual(semantic.data.results.map(row => [row.slug, row.source_id]), [['z', 'brain'], ['a', 'other']]);
  assert.equal(semantic.data.results[1].snippet, 'Related words');
  const events = (await request('search.literal.stream', { q: 'literal phrase' })).slice(0, -1);
  assert.deepEqual(events.map(frame => frame.event), ['progress', 'batch', 'batch', 'batch', 'progress', 'batch', 'done']);
  assert.deepEqual(events.filter(frame => frame.event === 'batch').map(frame => frame.data.results.length), [20, 20, 1, 1]);
  assert.deepEqual(events.at(-1).data, {
    complete: true, reasons: [], pagesScanned: 20, unreadable: 0, matchCount: 42, excludedSlugPrefixes: ['system/'],
  });
  assert.deepEqual(calls.map(({ name }) => name), ['gbrain_search', 'gbrain_query', 'gbrain_search_exact', 'gbrain_search_exact']);
  assert.deepEqual(calls[0].arguments, { query: 'a phrase', limit: 50, snippet_chars: 180 });
  assert.equal(calls[1].arguments.expand, false);
  assert.deepEqual(calls[3].arguments, { phrase: 'literal phrase', source_id: '__all__', limit: 50, max_seconds: 5, after: 10 });
});

test('literal pagination keeps matches and reports incomplete coverage', async t => {
  const cases = [
    ['unreadable_pages', [
      { scan: { ...next([hit('first')]), incomplete_reasons: ['limit', 'unreadable_pages'], unreadable: { total: 2 } } },
      { scan: scan([hit('second')]) },
    ]],
    ['degraded', [{ scan: next([hit('first')]), degraded: true }, { scan: scan([hit('second')]) }]],
    ['cursor_stalled', [{ scan: next([hit('first')]) }, { scan: next([hit('second')]) }]],
    ['request_failed', [{ scan: next([hit('first')]) }, new Error('unavailable')]],
    ['unresumable', [{ scan: { ...next([hit('first')]), resume_after: null } }]],
    ['batch_guard', [{ scan: next([hit('first')]) }], { maxCalls: 1 }],
  ];
  for (const [reason, pages, options] of cases) await t.test(reason, async () => {
    const events = [];
    let called = 0;
    await scanLiteral(async () => {
      const page = pages[called++];
      if (page instanceof Error) throw page;
      return page;
    }, 'literal phrase', {
      ...options, signal: new AbortController().signal, emit: (event, data) => events.push({ event, data }),
    });
    assert.equal(called, pages.length);
    assert.deepEqual(events.filter(e => e.event === 'batch').flatMap(e => e.data.results.map(row => row.slug)),
      pages.flatMap(page => page.scan?.matches.map(row => row.slug) ?? []));
    assert.equal(events.at(-1).event, 'done');
    assert.equal(events.at(-1).data.complete, false);
    assert.ok(events.at(-1).data.reasons.includes(reason));
    if (reason === 'unreadable_pages') assert.equal(events.at(-1).data.unreadable, 2);
  });
});

test('literal pagination follows a limit cursor and deduplicates by source and slug', async () => {
  const first = Array.from({ length: 41 }, (_, i) => hit('page/' + i));
  const pages = [
    { scan: { ...next(first), incomplete_reasons: ['limit'] } },
    { scan: scan([first[0], hit(first[0].slug, 'other')]) },
  ];
  const cursors = [], batches = [];
  let coverage;
  await scanLiteral(async (name, args) => {
    assert.equal(name, 'search_exact');
    cursors.push(args.after);
    return pages.shift();
  }, 'literal phrase', {
    signal: new AbortController().signal,
    emit: (event, data) => {
      if (event === 'batch') batches.push(data.results);
      if (event === 'done') coverage = data;
    },
  });
  assert.deepEqual(cursors, [undefined, 10]);
  assert.deepEqual(batches.map(batch => batch.length), [20, 20, 1, 1]);
  assert.equal(batches.at(-1)[0].source_id, 'other');
  assert.deepEqual(coverage, {
    complete: true, reasons: [], pagesScanned: 20, unreadable: 0, matchCount: 42, excludedSlugPrefixes: ['system/'],
  });
});

test('literal cancellation reaches the active GBrain request and ends without confirmed coverage', async () => {
  const controller = new AbortController();
  const events = [];
  let called = 0;
  await scanLiteral(async (_name, _args, { signal }) => {
    called++;
    if (called === 1) return { scan: next([hit('first')]) };
    controller.abort();
    signal.throwIfAborted();
  }, 'literal phrase', { signal: controller.signal, emit: event => events.push(event) });
  assert.equal(called, 2);
  assert.deepEqual(events, ['progress', 'batch', 'progress']);
});
