import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { call, close } from './gbrain.mjs';

test('GBrain uses Streamable HTTP and the wrapper’s prefixed tool names', { timeout: 10000 }, async () => {
  const calls = [];
  const hits = Array.from({ length: 50 }, (_, i) => ({ slug: `hit-${i}`, score: i }));
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/mcp') {
      res.writeHead(405).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    if (method === 'notifications/initialized') {
      res.writeHead(202).end();
      return;
    }
    let result;
    if (method === 'initialize') {
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'wrapper', version: '1.0.0' } };
    } else if (method === 'tools/call') {
      calls.push(params);
      result = params.name === 'gbrain_search' ? { content: [
        { type: 'text', text: JSON.stringify(hits) },
        { type: 'text', text: '[gbrain search]\nRanked results.' },
        { type: 'text', text: '[gbrain degraded: held_files]\nSome files were held.' },
      ] } : params.name === 'gbrain_list_pages'
        ? { content: [
          { type: 'text', text: JSON.stringify([{ slug: 'example' }]) },
          { type: 'text', text: '[gbrain notice listing_truncated kind=info]\nwhy: More pages match.' },
        ], _meta: { gbrain_notices: [{ code: 'listing_truncated', kind: 'info' }] } }
        : { isError: true, content: [{ type: 'text', text: 'Unknown exposed tool' }] };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const previous = process.env.GBRAIN_MCP_URL;
  process.env.GBRAIN_MCP_URL = `http://127.0.0.1:${server.address().port}/mcp`;
  try {
    const pages = await call('list_pages', { limit: 1, offset: 0 });
    assert.deepEqual(calls, [{ name: 'gbrain_list_pages', arguments: { limit: 1, offset: 0 } }]);
    assert.deepEqual(pages, [{ slug: 'example' }]);
    assert.deepEqual(await call('search', { query: 'example', limit: 50 }), hits);
  } finally {
    if (previous === undefined) delete process.env.GBRAIN_MCP_URL;
    else process.env.GBRAIN_MCP_URL = previous;
    await close();
    await new Promise((resolve) => server.close(resolve));
  }
});
