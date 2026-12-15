import test from 'node:test';
import assert from 'node:assert/strict';
import { createPerformance } from './performance.mjs';

test('performance separates overlapping requests, aggregates calls and omits payloads', async () => {
  const lines = [];
  const perf = createPerformance({ threshold: 0, emit: event => lines.push(event) });
  await Promise.all(['graph', 'queue'].map(route => {
    const request = perf.request(route, 'GET');
    return request.run(async () => {
      await Promise.resolve();
      const call = perf.mcp('http', 'list_pages');
      call.finish({ outcome: 'timeout', connectMs: 2, rpcMs: 8, decodeMs: 0, secret: 'never-log' });
      request.finish(200, 'finished');
      request.finish(200, 'finished');
    });
  }));
  assert.equal(lines.length, 2);
  assert.notEqual(lines[0].id, lines[1].id);
  for (const event of lines) {
    const summary = event.mcp['http:list_pages'];
    assert.equal(summary.count, 1);
    assert.equal(summary.outcomes.timeout, 1);
    assert.equal(summary.maxRpcMs, 8);
    assert.doesNotMatch(JSON.stringify(event), /secret|never-log/);
  }
});
