import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSettings } from './settings.mjs';

const luna = 'litellm:openai/gpt-6-luna';
const sol = 'litellm:openai/gpt-6.1-sol';

test('settings persistence, client leases, and model readback with no network listeners', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'atlas-settings-in-memory-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const path = join(directory, 'settings.json');
  const fixture = join(directory, 'stdio.mjs');
  const log = join(directory, 'calls');
  const healthy = join(directory, 'healthy');
  await writeFile(fixture, `
    import { appendFileSync, existsSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      let result;
      if (method === 'initialize') {
        result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
      } else {
        appendFileSync(${JSON.stringify(log)}, params.name + '\\n');
        const value = params.name === 'get_stats' && existsSync(${JSON.stringify(healthy)}) ? { page_count: 5 } : { error: 'unavailable' };
        result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    }
  `);
  let cliModel = luna;
  let autoDrainEnabled = false;
  let exact = true;
  const cliCalls = [];
  const options = {
    http: { call: async () => ({ page_count: 12 }), close: async () => {} },
    maintenanceBusy: () => false,
    autoDrainEnabled: () => autoDrainEnabled,
    trustedMcp: true,
    nousEnabled: true,
    path,
    stdio: () => new StdioClientTransport({ command: process.execPath, args: [fixture] }),
    async executeModel(args) {
      cliCalls.push(args);
      if (args[1] === 'set') cliModel = exact ? args[3] : args[3] + ' ';
      return { stdout: cliModel + '\n' };
    },
  };
  const settings = createSettings(options);
  t.after(() => settings.close());
  assert.equal((await settings.switchTransport('stdio')).status, 502);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.equal(settings.transport().transport, 'http');
  assert.equal((await settings.switchTransport('file:///not-an-endpoint')).status, 400);

  assert.equal((await settings.saveModel('outside-allowlist')).status, 400);
  autoDrainEnabled = true;
  assert.equal((await settings.switchTransport('stdio')).status, 409);
  assert.equal((await settings.saveModel(sol)).status, 409);
  autoDrainEnabled = false;
  assert.deepEqual(cliCalls, []);
  assert.equal((await settings.saveModel(luna)).status, 200);
  assert.deepEqual(cliCalls, [['config', 'get', 'models.default']]);
  assert.deepEqual((await settings.saveModel(sol)).body, { current: sol });
  assert.deepEqual(cliCalls.slice(-3), [
    ['config', 'get', 'models.default'], ['config', 'set', 'models.default', sol], ['config', 'get', 'models.default'],
  ]);
  for (const model of ['litellm:z-ai/glm-5.3-flashx', 'litellm:deepseek/deepseek-v4.1-flash', 'litellm:anthropic/claude-haiku-5.5']) {
    assert.ok((await settings.modelSettings()).models.includes(model));
    assert.deepEqual((await settings.saveModel(model)).body, { current: model });
  }
  exact = false;
  assert.equal((await settings.saveModel(luna)).status, 502);

  await writeFile(healthy, '');
  assert.equal((await settings.switchTransport('stdio')).status, 200);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(createSettings(options).transport(), { transport: 'stdio' });
  assert.equal((await settings.saveModel(sol)).status, 403);
  const started = Promise.withResolvers();
  const continueRead = Promise.withResolvers();
  const pinned = settings.readBrain(async ({ call }) => {
    started.resolve();
    await continueRead.promise;
    await assert.rejects(call('delete_page'), /unavailable/);
    return call('get_stats');
  });
  await started.promise;
  assert.equal((await settings.switchTransport('http')).status, 200);
  assert.deepEqual(await settings.readBrain(({ call }) => call('get_stats')), { page_count: 12 });
  continueRead.resolve();
  assert.deepEqual(await pinned, { page_count: 5 });
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['get_stats', 'get_stats', 'get_stats']);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { transport: 'http' });
});
