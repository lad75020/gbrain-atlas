import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAtomDrain } from './atom-drain.mjs';

const job = {
  id: 12, name: 'extract-atoms-drain', status: 'waiting', queue: 'default',
  created_at: '2026-03-01T12:00:00Z', data: { sourceId: 'brain', window: 120 },
  max_attempts: 1, timeout_ms: 600000,
};

function fixture({ call, execute, now = () => Date.parse(job.created_at) } = {}) {
  return createAtomDrain(call ?? (async (name) => {
    if (name === 'get_job_stats') return { by_status: {} };
    if (name === 'get_job') return { ...job, status: 'active' };
    return [];
  }), {
    cli: '/fixture/gbrain', trustedMcp: true, now,
    execute: execute ?? (async () => ({ stdout: JSON.stringify(job) })),
  });
}

test('confirms the fixed drain command by exact MCP job ID', async () => {
  const drain = fixture({
    execute: async (file, args, options) => {
      assert.equal(file, '/fixture/gbrain');
      assert.deepEqual(args, [
        'jobs', 'submit', 'extract-atoms-drain', '--params', '{"sourceId":"brain","window":120}',
        '--queue', 'default', '--max-attempts', '1', '--timeout-ms', '600000',
      ]);
      assert.ok(options.timeout > 0 && options.maxBuffer > 0);
      assert.ok(options.env?.PATH.split(':').includes('/Users/laurent/.bun/bin'), 'atom CLI must find Bun under launchd');
      return { stdout: JSON.stringify(job) };
    },
  });
  assert.deepEqual(await drain(), { status: 202, body: { jobId: job.id } });
});

test('uncertain CLI output stays sanitized and triggers only one invocation', async () => {
  let submissions = 0;
  const drain = fixture({ execute: async () => {
    submissions++;
    throw new Error('private command output');
  } });
  const result = await drain();
  assert.equal(result.status, 502);
  assert.match(result.body.error, /could not be verified/i);
  assert.doesNotMatch(JSON.stringify(result.body), /private|jobId/);
  assert.equal(submissions, 1);
});

test('the verified receipt coalesces exact status reads and retains a curated terminal outcome', async () => {
  let time = Date.parse(job.created_at);
  let jobReads = 0;
  const terminal = Promise.withResolvers();
  const drain = fixture({
    now: () => time,
    call: async (name, args) => {
      if (name === 'get_job_stats') return { by_status: {} };
      if (name !== 'get_job') return [];
      assert.deepEqual(args, { id: job.id });
      return ++jobReads === 1 ? { ...job, status: 'active' } : terminal.promise;
    },
  });
  assert.equal((await drain()).status, 202);
  assert.deepEqual(await drain.status(), { job: { id: job.id, state: 'running' }, repairLock: 'pending' });
  time += 2000;
  const reads = [drain.status(), drain.status()];
  terminal.resolve({ ...job, status: 'completed', result: { status: 'skipped', deferred: true, detail: 'private' } });
  const status = { job: { id: job.id, state: 'deferred' }, repairLock: 'clear' };
  assert.deepEqual(await Promise.all(reads), [status, status]);
  time += 60_000;
  assert.deepEqual(await drain.status(), status);
  assert.equal(jobReads, 2);
});

test('a slow but complete queue observation enables the control when no drain is pending', async () => {
  const drain = fixture({ call: async (name, args, { signal }) => {
    if (name === 'get_job_stats') return { by_status: { active: 1, completed: 100 } };
    if (args.status === 'paused') {
      await new Promise(resolve => setTimeout(resolve, 3200));
      signal.throwIfAborted();
    }
    return [];
  } });
  assert.equal((await drain.status()).repairLock, 'clear');
});

test('execFile runs a disposable executable at an absolute path containing spaces', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'atlas-atom-drain-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cli = join(directory, 'fake gbrain.mjs');
  const args = ['jobs', 'submit', 'extract-atoms-drain', '--params', '{"sourceId":"brain","window":120}',
    '--queue', 'default', '--max-attempts', '1', '--timeout-ms', '600000'];
  await writeFile(cli, `#!${process.execPath}
if (JSON.stringify(process.argv.slice(2)) !== ${JSON.stringify(JSON.stringify(args))}) process.exit(1);
console.error('private CLI output');
console.log(${JSON.stringify(JSON.stringify(job))});
`, { mode: 0o700 });
  const drain = createAtomDrain(async (name, args) => {
    if (name === 'get_job_stats') return { by_status: {} };
    if (name === 'get_job' && args.id === job.id) return job;
    return [];
  }, { cli, trustedMcp: true });
  assert.deepEqual(await drain(), { status: 202, body: { jobId: job.id } });
});

test('missing unfenced stats or an incomplete history prevents submission', async () => {
  const full = Array.from({ length: 100 }, (_, id) => ({ ...job, id: id + 1, status: 'completed' }));
  for (const [stats, history] of [[null, []], [{ by_status: {} }, full]]) {
    const drain = fixture({
      call: async (name, args) => name === 'get_job_stats' ? stats : args.status ? [] : history,
      execute: async () => assert.fail('CLI must not run'),
    });
    assert.equal((await drain()).status, 503);
  }
});
