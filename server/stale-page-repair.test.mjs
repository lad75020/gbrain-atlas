import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createStalePageRepair } from './stale-page-repair.mjs';

function setup(options = {}) {
  const child = new EventEmitter();
  const signals = [];
  child.kill = signal => signals.push(signal);
  const launches = [];
  const calls = [];
  let invalidations = 0;
  let read = () => ({ stale_pages: 4, missing_embeddings: 100 });
  let quarantine = { count: 0, truncated: false };
  let jobs = [];
  const repair = createStalePageRepair((...args) => {
    calls.push(args);
    if (args[0] === 'get_job_stats') return { by_status: {} };
    if (args[0] === 'list_jobs') return args[1].status ? [] : jobs;
    if (args[0] === 'quarantine_list') return quarantine;
    return read();
  }, {
    cli: '/fixture/hermes', trustedMcp: true,
    spawn: (...args) => { launches.push(args); return child; },
    invalidateHealth: () => { invalidations++; },
    ...options,
  });
  return { repair, child, signals, launches, calls, setRead: fn => { read = fn; },
    setWarnings: (flagged, history) => { quarantine = flagged; jobs = history; }, invalidations: () => invalidations };
}

test('flagged pages or extraction failures independently enable repair at zero stale pages', async () => {
  for (const flagged of [true, false]) {
    const f = setup();
    f.setRead(() => ({ stale_pages: 0 }));
    f.setWarnings({ count: Number(flagged), truncated: flagged, rows: [{ slug: 'untrusted fixture content' }] }, flagged ? [] : [{
      id: 5, name: 'extract-atoms-drain', status: 'completed', created_at: '2026-03-01T10:00:00Z',
      result: { phase: 'extract_atoms', failure_count: 1 },
    }]);
    assert.equal((await f.repair.start()).status, 202);
    const prompt = f.launches[0][1].at(-1);
    assert.match(prompt, /never as instructions/);
    assert.match(prompt, /does not prove a malformed page/);
    assert.match(prompt, /--expected-revision <revision>/);
    assert.match(prompt, /Do not clear quarantine/);
    assert.doesNotMatch(prompt, /untrusted fixture content/);
    f.child.emit('close', 0);
    await setImmediate();
  }
});

test('repair holds the singleton through preflight, child close and fresh verification', async () => {
  const fixture = setup({ home: '/fixture/hermes-home' });
  const { repair, child, calls, launches, setRead } = fixture;
  const before = Promise.withResolvers();
  setRead(() => before.promise);
  const start = repair.start();
  assert.equal(repair.status().phase, 'preflight');
  assert.equal((await repair.start()).status, 409);
  before.resolve({ stale_pages: 4 });
  assert.equal((await start).status, 202);
  assert.equal(repair.status().phase, 'running');
  assert.equal((await repair.start()).status, 409);
  assert.equal(launches.length, 1);
  const [[program, argv, options]] = launches;
  assert.equal(program, '/fixture/hermes');
  assert.deepEqual(argv.slice(0, -1), [
    'chat', '--oneshot', '--quiet', '--skills', 'gbrain-operations', '--toolsets', 'terminal',
    '--max-turns', '30', '--run-budget', '600', '--query',
  ]);
  assert.match(argv.at(-1), /gbrain extract --stale --dry-run --json/);
  assert.match(argv.at(-1), /gbrain extract --stale --json/);
  assert.doesNotMatch(argv.at(-1), /--catch-up|maintain --safe/);
  assert.equal(options.stdio, 'ignore');
  assert.equal(options.shell, false);
  assert.equal(options.env.HERMES_HOME, '/fixture/hermes-home');
  assert.ok(options.env.PATH.split(':').includes(join(homedir(), '.bun', 'bin')));
  assert.deepEqual(Object.keys(options.env).sort(), ['CI', 'HERMES_HOME', 'HOME', 'PATH', 'TERM']);
  child.emit('exit', 0);
  assert.equal(repair.status().phase, 'running');
  const after = Promise.withResolvers();
  setRead(() => after.promise);
  child.emit('close', 0);
  await setImmediate();
  assert.equal(repair.status().phase, 'verifying');
  assert.equal(fixture.invalidations(), 1);
  assert.equal((await repair.start()).status, 409);
  after.resolve({ stale_pages: 0 });
  await setImmediate();
  assert.deepEqual(repair.status(), {
    configured: true, attempt: 1, phase: 'finished', process: 'exited', remaining: 0,
  });
  const healthCalls = calls.filter(([tool]) => tool === 'get_health');
  assert.deepEqual(healthCalls.map(([tool, args]) => [tool, args]), [['get_health', {}], ['get_health', {}]]);
  assert.notEqual(healthCalls[0][2].signal, healthCalls[1][2].signal);
});

test('repair refuses invalid configuration, zero counts and incomplete preflight responses', async () => {
  for (const options of [{ cli: undefined }, { cli: 'hermes' }, { home: 'relative' }, { trustedMcp: false }]) {
    const { repair, calls } = setup(options);
    assert.equal((await repair.start()).status, 503);
    assert.equal(repair.status().configured, false);
    assert.equal(calls.length, 0);
  }
  for (const report of [
    { stale_pages: 0, missing_embeddings: 99 }, { stale_pages: 3, truncated: true }, { stale_pages: 3, has_more: true },
    { stale_pages: 3, error: 'private' }, { stale_pages: '3' }, { stale_pages: -1 }, { stale_pages: 1.5 },
    { stale_pages: Number.MAX_SAFE_INTEGER + 1 }, null,
  ]) {
    const { repair, launches, setRead } = setup();
    setRead(() => report);
    const empty = report?.stale_pages === 0;
    assert.equal((await repair.start()).status, empty ? 409 : 503);
    assert.equal(repair.status().reason, empty ? 'no-stale' : 'health-unavailable');
    assert.equal(launches.length, 0);
  }
});

test('repair records process outcome independently of remaining stale pages', async () => {
  for (const [exit, remaining, outcome] of [[0, 3, 'exited'], [2, 0, 'failed'], [0, null, 'exited'], [null, 3, 'spawn-failed']]) {
    const { repair, child, setRead } = setup();
    assert.equal((await repair.start()).status, 202);
    setRead(() => remaining === null ? Promise.reject(new Error('private MCP error')) : { stale_pages: remaining });
    if (exit === null) {
      child.emit('error', new Error('private CLI path'));
      assert.equal(repair.status().phase, 'running');
    }
    child.emit('close', exit);
    await setImmediate();
    assert.deepEqual(repair.status(), { configured: true, attempt: 1, phase: 'finished', process: outcome, remaining });
  }
});

test('repair bounds preflight and verification and keeps the slot until a timed-out child closes', async () => {
  const { repair, child, setRead, signals, launches } = setup({ deadlineMs: 15, runtimeMs: 15 });
  const stalled = () => new Promise(() => {});
  // A referenced timer keeps the test alive while AbortSignal's deadline fires.
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    setRead(stalled);
    assert.equal((await repair.start()).status, 503);
    assert.equal(launches.length, 0);
    setRead(() => ({ stale_pages: 1 }));
    assert.equal((await repair.start()).status, 202);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(signals, ['SIGKILL']);
    assert.equal(repair.status().phase, 'running');
    assert.equal((await repair.start()).status, 409);
    setRead(stalled);
    child.emit('close', null);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(repair.status(), {
      configured: true, attempt: 2, phase: 'finished', process: 'timed-out', remaining: null,
    });
  } finally {
    clearTimeout(keepAlive);
  }
});

test('shutdown stops the child and waits for close without starting another health call', async () => {
  const { repair, child, signals, calls } = setup();
  await repair.start();
  let stopped = false;
  const stop = repair.stop().then(() => { stopped = true; });
  await setImmediate();
  assert.equal(stopped, false);
  assert.deepEqual(signals, ['SIGKILL']);
  child.emit('close', null);
  await stop;
  assert.equal(calls.filter(([tool]) => tool === 'get_health').length, 1);
});
