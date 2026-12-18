import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const luna = 'litellm:openai/gpt-6-luna';
const sol = 'litellm:openai/gpt-6.1-sol';
const paths = (directory, ...names) => names.map(name => join(directory, name));

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'atlas-settings-test-'));
  const [settingsPath, native, nativeLog, badStats, graphGate, config, modelLog, mismatch] = paths(directory,
    'settings.json', 'native.mjs', 'native.jsonl', 'bad-stats', 'graph-gate', 'model', 'model.jsonl', 'mismatch');
  const get = ['config', 'get', 'models.default'];
  await writeFile(config, luna);
  await writeFile(native, `
    import { appendFileSync, existsSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    import { setTimeout as delay } from 'node:timers/promises';
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      let result;
      if (method === 'initialize') {
        result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'native fixture', version: '1' } };
      } else {
        const { name } = params;
        appendFileSync(${JSON.stringify(nativeLog)}, JSON.stringify(name) + '\\n');
        let value;
        if (name === 'get_stats') value = existsSync(${JSON.stringify(badStats)}) ? { error: 'private fixture failure' } : { page_count: 7 };
        if (name === 'get_brain_identity') value = { engine: 'pglite' };
        if (name === 'list_pages') {
          while (existsSync(${JSON.stringify(graphGate)})) await delay(15);
          value = [{ slug: 'native/page' }];
        }
        if (name === 'get_links' || name === 'get_backlinks' || name === 'list_jobs') value = [];
        if (name === 'get_page') value = { slug: 'native/page', source_id: 'brain', revision: 'r1' };
        if (name === 'search') value = [];
        result = { content: [{ type: 'text', text: JSON.stringify(value ?? {}) }] };
        if (name === 'search') result.content.push({ type: 'text', text: '0 results.' });
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    }
  `);
  const wrapperCalls = [];
  let httpHealthy = true;
  const wrapper = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/mcp') return res.writeHead(405).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return res.writeHead(202).end();
    let result;
    if (method === 'initialize') {
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'wrapper fixture', version: '1' } };
    } else {
      wrapperCalls.push(params.name);
      const value = ({
        gbrain_get_stats: httpHealthy ? { page_count: 2 } : { error: 'private fixture failure' },
        gbrain_get_brain_identity: { engine: 'postgres' },
        gbrain_list_pages: [{ slug: 'http/page' }],
        gbrain_get_page: { slug: 'http/page', source_id: 'brain', revision: 'http-r1' },
        gbrain_get_links: [],
        gbrain_get_backlinks: [],
      })[params.name] ?? {};
      result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  const children = new Set();
  t.after(async () => {
    await rm(graphGate, { force: true });
    await Promise.all([...children].map(stop));
    await new Promise(resolve => wrapper.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  wrapper.listen(0, '127.0.0.1');
  await once(wrapper, 'listening');

  async function stop(child) {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill('SIGTERM');
      await stopped;
    }
  }

  async function start({ optIn = true, trusted = true } = {}) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
      import { appendFile, readFile, writeFile, access } from 'node:fs/promises';
      import { startAtlas } from './server/index.mjs';
      const native = () => new StdioClientTransport({ command: process.execPath, args: [${JSON.stringify(native)}] });
      startAtlas({
        ${trusted ? 'trustedOperationsMcpUrl: process.env.GBRAIN_MCP_URL,' : ''}
        stdio: native,
        graphStdio: native,
        async executeModel(args) {
          await appendFile(${JSON.stringify(modelLog)}, JSON.stringify(args) + '\\n');
          if (JSON.stringify(args) === JSON.stringify(${JSON.stringify(get)})) {
            return { stdout: await readFile(${JSON.stringify(config)}, 'utf8') + '\\n' };
          }
          if (args.length !== 4 || args.slice(0, 3).join(' ') !== 'config set models.default') throw new Error('unexpected CLI args');
          if (!await access(${JSON.stringify(mismatch)}).then(() => true, () => false)) {
            await writeFile(${JSON.stringify(config)}, args[3]);
          }
          return { stdout: args[3] + '\\n' };
        },
      });
    `], {
      env: {
        PATH: process.env.PATH, PORT: '0', ATLAS_SETTINGS_PATH: settingsPath, ATLAS_NOUS_MODEL_WRITES: optIn ? '1' : '',
        GBRAIN_MCP_URL: `http://127.0.0.1:${wrapper.address().port}/mcp`,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    children.add(child);
    child.once('exit', () => children.delete(child));
    const [chunk] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(6000) });
    const base = chunk.toString().match(/http:\/\/127\.0\.0\.1:[1-9]\d*/)?.[0];
    assert.ok(base);
    return {
      fetch: path => fetch(base + path),
      get: async path => {
        const response = await fetch(base + path);
        assert.equal(response.status, 200);
        return response.json();
      },
      write: (path, body, { origin = base, method = 'PUT' } = {}) => fetch(base + path, {
        method, headers: { Origin: origin, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
        body: JSON.stringify(body),
      }),
      stop: () => stop(child),
    };
  }
  async function lines(path) {
    return (await readFile(path, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    })).trim().split('\n').filter(Boolean).map(JSON.parse);
  }
  return {
    start, settingsPath, badStats, graphGate, mismatch, config, wrapperCalls, get,
    failHttp: () => { httpHealthy = false; },
    stopHttp: () => new Promise(resolve => wrapper.close(resolve)),
    nativeCalls: () => lines(nativeLog), modelCalls: () => lines(modelLog),
  };
}

const transport = '/api/settings/transport';
const model = '/api/settings/model';

test('Atlas preflights both transports, persists only success while graph work continues across a switch', { timeout: 20000 }, async t => {
  const f = await setup(t);
  const a = await f.start();
  assert.deepEqual(await a.get(transport), { transport: 'http' });
  assert.equal((await a.get('/api/health/operations')).engine.message, 'PostgreSQL connection confirmed.');
  assert.equal((await a.write(transport, { transport: 'http' })).status, 200);
  assert.equal((await a.write(transport, { transport: 'stdio', url: 'http://example.test' })).status, 400);
  assert.equal((await a.write(transport, { transport: 'stdio' }, { origin: 'https://example.test' })).status, 403);
  assert.deepEqual(await f.nativeCalls(), []);
  await writeFile(f.badStats, '');
  const failed = await a.write(transport, { transport: 'stdio' });
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /private fixture/);
  await assert.rejects(readFile(f.settingsPath), { code: 'ENOENT' });
  assert.deepEqual(await a.get(transport), { transport: 'http' });

  await rm(f.badStats);
  assert.deepEqual(await (await a.write(transport, { transport: 'stdio' })).json(), { transport: 'stdio' });
  assert.deepEqual(JSON.parse(await readFile(f.settingsPath, 'utf8')), { transport: 'stdio' });
  assert.equal((await stat(f.settingsPath)).mode & 0o777, 0o600);
  assert.equal((await a.get('/api/health/operations')).engine.message, 'PGlite connection confirmed.');
  assert.equal((await a.get('/api/page?slug=native/page')).revision, null);
  assert.deepEqual(await a.get('/api/search?q=fixture'), { results: [] });
  assert.equal((await a.write('/api/page', { slug: 'native/page', sourceId: 'brain', revision: 'r1' }, { method: 'DELETE' })).status, 403);
  for (const operation of ['atom-drain', 'stale-page-repair']) {
    assert.equal((await a.write(`/api/operations/${operation}`, {}, { method: 'POST' })).status, 403);
  }
  assert.equal((await a.write(model, { model: sol })).status, 403);
  assert.deepEqual(await f.modelCalls(), []);
  assert.ok(!(await f.nativeCalls()).some(name => name.startsWith('gbrain_')));

  await a.stop();
  const b = await f.start();
  assert.deepEqual(await b.get(transport), { transport: 'stdio' });
  assert.deepEqual(await b.get('/api/health'), { connected: true, stats: { page_count: 7 } });

  await writeFile(f.graphGate, '');
  const runningGraph = b.get('/api/graph?showLinks=true');
  for (let tries = 0; !(await f.nativeCalls()).includes('list_pages'); tries++) {
    assert.ok(tries < 100);
    await delay(15);
  }
  assert.equal((await b.write(transport, { transport: 'http' })).status, 200);
  assert.equal((await b.get('/api/health/operations')).engine.message, 'PostgreSQL connection confirmed.');
  await rm(f.graphGate);
  const graph = await runningGraph;
  assert.equal(graph.pages[0].slug, 'native/page');
  assert.equal(graph.linkErrors, 0);
  assert.ok(!f.wrapperCalls.includes('gbrain_get_links'));
  assert.deepEqual(JSON.parse(await readFile(f.settingsPath, 'utf8')), { transport: 'http' });

  let switchBack;
  for (let tries = 0; tries < 100; tries++) {
    switchBack = await b.write(transport, { transport: 'stdio' });
    if (switchBack.status !== 409) break;
    await delay(15);
  }
  assert.equal(switchBack.status, 200);
  f.failHttp();
  assert.equal((await b.write(transport, { transport: 'http' })).status, 502);
  assert.deepEqual(JSON.parse(await readFile(f.settingsPath, 'utf8')), { transport: 'stdio' });
});

test('all canvas routes use stdio with HTTP selected and with the wrapper offline', { timeout: 15000 }, async t => {
  const f = await setup(t);
  const a = await f.start();
  assert.deepEqual(await a.get(transport), { transport: 'http' });
  assert.equal((await a.get('/api/page?slug=http/page')).revision, 'http-r1');
  assert.deepEqual(await f.nativeCalls(), []);
  const inspectorCalls = [...f.wrapperCalls];
  assert.deepEqual([...inspectorCalls].sort(), ['gbrain_get_backlinks', 'gbrain_get_links', 'gbrain_get_page']);

  async function checkCanvas() {
    const [graph, stream, retry] = await Promise.all([
      a.get('/api/graph?showLinks=true'),
      a.fetch('/api/graph/stream'),
      a.fetch('/api/graph/links'),
    ]);
    assert.deepEqual(graph.pages.map(page => page.slug), ['native/page']);
    assert.equal(graph.linkErrors, 0);
    for (const response of [stream, retry]) assert.equal(response.status, 200);
    const streamed = await stream.text();
    assert.match(streamed, /event: pages\ndata: .*native\/page/);
    assert.match(streamed, /event: done/);
    const retried = await retry.text();
    assert.match(retried, /event: batch\ndata: .*"linkErrors":0/);
    assert.match(retried, /event: done/);
  }
  await checkCanvas();
  assert.deepEqual(f.wrapperCalls, inspectorCalls);
  await f.stopHttp();
  await checkCanvas();
  assert.deepEqual(await a.get(transport), { transport: 'http' });
  assert.equal((await a.fetch('/api/page?slug=http/page')).status, 502);
  const nativeCalls = await f.nativeCalls();
  assert.equal(nativeCalls.filter(name => name === 'list_pages').length, 6);
  assert.equal(nativeCalls.filter(name => name === 'get_links').length, 6);
  assert.ok(nativeCalls.every(name => name === 'list_pages' || name === 'get_links'));
});

test('Atlas performs only the allowlisted model CLI operations and requires exact readback', { timeout: 15000 }, async t => {
  const f = await setup(t);
  const models = [luna, sol, 'litellm:z-ai/glm-5.3-flashx', 'litellm:deepseek/deepseek-v4.1-flash', 'litellm:anthropic/claude-haiku-5.5'];
  const disabled = await f.start({ optIn: false });
  assert.deepEqual(await disabled.get(model), { current: luna, readable: true, models, writable: false });
  assert.equal((await disabled.write(model, { model: sol })).status, 403);
  await disabled.stop();

  const untrusted = await f.start({ trusted: false });
  assert.equal((await untrusted.write(model, { model: sol })).status, 403);
  await untrusted.stop();

  const a = await f.start();
  assert.deepEqual(await a.get(model), { current: luna, readable: true, models, writable: true });
  assert.equal((await a.write(model, { model: 'openai:gpt-6-luna' })).status, 400);
  assert.equal((await a.write(model, { model: sol, key: 'fallback' })).status, 400);
  assert.equal((await a.write(model, { model: sol }, { origin: 'https://example.test' })).status, 403);
  assert.deepEqual(await f.modelCalls(), [f.get, f.get]);
  assert.deepEqual(await (await a.write(model, { model: luna })).json(), { current: luna });
  assert.deepEqual(await f.modelCalls(), [f.get, f.get, f.get]);

  assert.deepEqual(await (await a.write(model, { model: sol })).json(), { current: sol });
  assert.equal(await readFile(f.config, 'utf8'), sol);
  const setSol = ['config', 'set', 'models.default', sol];
  assert.deepEqual((await f.modelCalls()).slice(-3), [f.get, setSol, f.get]);

  await writeFile(f.mismatch, '');
  assert.equal((await a.write(model, { model: luna })).status, 502);
  assert.equal(await readFile(f.config, 'utf8'), sol);
  assert.deepEqual((await f.modelCalls()).slice(-3), [f.get, ['config', 'set', 'models.default', luna], f.get]);
  await assert.rejects(readFile(f.settingsPath), { code: 'ENOENT' });
});
