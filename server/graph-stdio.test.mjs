import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setImmediate } from 'node:timers/promises';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createGraphStdioPool } from './graph-stdio.mjs';

function fixture(context, options = { concurrency: 16 }) {
  const workers = [];
  let live = 0;
  let peak = 0;
  const pool = createGraphStdioPool(() => {
    const [client, peer] = InMemoryTransport.createLinkedPair();
    const worker = { peer, pending: null };
    workers.push(worker);
    peak = Math.max(peak, ++live);
    peer.onclose = () => { live--; };
    peer.onmessage = ({ id, method, params }) => {
      if (method === 'initialize') {
        return peer.send({ jsonrpc: '2.0', id, result: {
          protocolVersion: params.protocolVersion, capabilities: { tools: {} },
          serverInfo: { name: 'graph fixture', version: '1' },
        } });
      }
      if (method !== 'tools/call') return;
      assert.equal(worker.pending, null, 'worker already has an in-flight call');
      worker.pending = { id, ...params, context: context?.getStore() };
    };
    worker.reply = (isError = false) => {
      const { id } = worker.pending;
      worker.pending = null;
      return peer.send({ jsonrpc: '2.0', id, result: {
        isError, content: [{ type: 'text', text: isError ? 'fixture failure' : '[]' }],
      } });
    };
    return client;
  }, options);
  return { pool, workers, live: () => live, peak: () => peak };
}

test('default graph pool leaves database headroom and releases idle workers', async t => {
  const { pool, workers, live, peak } = fixture(undefined, { idleMs: 10 });
  t.after(() => pool.close());
  const calls = Array.from({ length: 8 }, () => pool.call('get_links'));
  for (let batch = 0; batch < 2; batch++) {
    await setImmediate();
    assert.equal(workers.length, 4);
    await Promise.all(workers.map(worker => worker.reply()));
  }
  await Promise.all(calls);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(peak(), 4);
  assert.equal(live(), 0);
});

test('graph stdio caps concurrent requests at 16, removes aborted queued work and reuses workers', async t => {
  const context = new AsyncLocalStorage();
  const { pool, workers, live, peak } = fixture(context);
  t.after(() => pool.close());
  assert.equal(workers.length, 0);
  await assert.rejects(pool.call('get_stats'), /Tool unavailable/);
  assert.equal(workers.length, 0);

  const first = new AbortController();
  const second = new AbortController();
  const group = signal => Array.from({ length: 8 }, () => pool.call('get_links', {}, { signal }));
  const calls = [...group(first.signal), ...group(second.signal)];
  const queued = new AbortController();
  const skipped = pool.call('get_page', { slug: 'aborted' }, { signal: queued.signal });
  const next = context.run('queued graph request', () => pool.call('list_pages'));
  await setImmediate();
  assert.equal(workers.length, 16);
  assert.ok(workers.every(worker => worker.pending?.name === 'get_links'));
  queued.abort();
  await assert.rejects(skipped, { name: 'AbortError' });
  assert.equal(workers.length, 16);

  await workers[0].reply();
  await setImmediate();
  assert.equal(workers[0].pending?.name, 'list_pages');
  assert.equal(workers[0].pending?.context, 'queued graph request');
  await Promise.all(workers.map(worker => worker.reply()));
  assert.deepEqual(await Promise.all([...calls, next]), Array.from({ length: 17 }, () => []));
  assert.equal(peak(), 16);
  await pool.close();
  assert.equal(live(), 0);
});

test('graph stdio replaces failed workers and shuts down active and queued calls', async t => {
  const { pool, workers, live, peak } = fixture();
  t.after(() => pool.close());
  const failed = assert.rejects(pool.call('get_page'), /fixture failure/);
  await setImmediate();
  await workers[0].reply(true);
  await failed;
  await setImmediate();
  assert.equal(live(), 0);

  const cancelled = new AbortController();
  const active = assert.rejects(pool.call('get_links', {}, { signal: cancelled.signal }), { name: 'AbortError' });
  await setImmediate();
  cancelled.abort();
  await active;
  await setImmediate();
  assert.equal(live(), 0);

  const pending = Array.from({ length: 18 }, () =>
    assert.rejects(pool.call('list_pages'), { name: 'AbortError' }));
  await setImmediate();
  assert.equal(live(), 16);
  const closed = pool.close();
  assert.equal(pool.close(), closed);
  await Promise.all([closed, ...pending]);
  assert.equal(live(), 0);
  assert.equal(peak(), 16);
  assert.equal(workers.length, 18);
  await assert.rejects(pool.call('list_pages'), { name: 'AbortError' });
});

test('graph stdio attempts a fresh connection after a factory failure', async () => {
  let starts = 0;
  const pool = createGraphStdioPool(() => {
    starts++;
    throw new Error('stdio unavailable');
  });
  try {
    await assert.rejects(pool.call('list_pages'), /stdio unavailable/);
    await assert.rejects(pool.call('list_pages'), /stdio unavailable/);
    assert.equal(starts, 2);
  } finally {
    await pool.close();
  }
});
