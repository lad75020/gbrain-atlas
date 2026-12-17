import test from 'node:test';
import assert from 'node:assert/strict';
import { createAtomDrain } from './atom-drain.mjs';
import { createDrainInterlock } from './drain-health.mjs';

const done = (remaining, extras = {}) => ({
  phase: 'extract_atoms', status: 'ok', remaining, extracted: 1, batches: 1, ...extras,
});

function fixture(options = {}) {
  const calls = [];
  const submissions = [];
  const jobs = new Map();
  const timers = new Set();
  const delays = [];
  const interlock = createDrainInterlock();
  let time = Date.parse('2026-03-01T12:00:00Z');
  const state = { backlog: 4, extra: [], verification: null, queueGate: null, sources: ['brain'] };
  const drain = createAtomDrain(async (tool, args) => {
    calls.push([tool, args]);
    if (tool === 'run_doctor' && state.doctorUnavailable) throw new Error('Temporary Doctor failure');
    if (tool === 'run_doctor') return state.doctor ?? {
      checks: [{ name: 'extract_atoms_backlog', status: 'ok', details: { backlog: state.backlog } }],
    };
    if (tool === 'sources_list') return { sources: state.sources.map(id => ({ id, page_count: 12 })) };
    if (tool === 'get_job_stats') {
      await state.queueGate?.promise;
      return { by_status: {} };
    }
    if (tool === 'get_job') {
      if (state.unavailable) throw new Error('Temporary MCP failure');
      return state.verification ?? jobs.get(args.id);
    }
    assert.equal(tool, 'list_jobs');
    const rows = [...jobs.values(), ...state.extra];
    return (args.status ? rows.filter(row => row.status === args.status) : rows).slice(0, args.limit);
  }, {
    cli: '/fixture/gbrain', trustedMcp: true, interlock, now: () => time,
    schedule: (fn, delay) => { timers.add(fn); delays.push(delay); return fn; }, cancel: fn => timers.delete(fn),
    execute: async (file, args, opts) => {
      assert.equal(file, '/fixture/gbrain');
      assert.deepEqual(args.slice(0, 13), ['jobs', 'submit', 'extract-atoms-drain', '--params', '{"sourceId":"brain","window":120}',
        '--queue', 'default', '--max-attempts', '1', '--timeout-ms', '600000', '--max-waiting', '1']);
      assert.equal(args[13], '--idempotency-key');
      assert.equal(opts.shell, false);
      const job = {
        id: submissions.length + 1, name: 'extract-atoms-drain', queue: 'default',
        status: 'waiting', created_at: new Date(time).toISOString(),
        data: { sourceId: 'brain', window: 120, __submitter: 'cli:jobs' }, max_attempts: 1, timeout_ms: 600000,
        idempotency_key: args[14],
      };
      submissions.push(job.id);
      if (state.late) { state.lateJob = job; throw new Error('CLI receipt timed out'); }
      jobs.set(job.id, job);
      return { stdout: JSON.stringify(job) };
    },
    ...options,
  });
  const tick = async (ms = 1500) => {
    time += ms;
    assert.equal(timers.size, 1);
    const [fn] = timers;
    timers.delete(fn);
    await fn();
  };
  const finish = (id, result, status = 'completed') => jobs.set(id, { ...jobs.get(id), status, result });
  return { drain, state, calls, submissions, jobs, tick, finish, interlock, timers, delays };
}

test('auto waits for a delayed correlated job and continues without duplicate submission', async () => {
  const f = fixture();
  f.state.late = true;
  f.drain.setAuto(true);
  await f.tick();
  assert.equal(f.drain.autoStatus().enabled, true);
  assert.equal(f.drain.autoStatus().operation, 'verifying');
  const job = f.state.lateJob;
  assert.match(job.idempotency_key, /^atlas-atom-/);
  f.state.extra.push({ ...job, id: 99, idempotency_key: null });
  await f.tick(60_000);
  assert.equal(f.drain.autoStatus().enabled, true);
  assert.deepEqual(f.submissions, [1]);
  f.jobs.set(job.id, { ...job, status: 'active' });
  await f.tick();
  assert.equal((await f.drain.status()).job.id, job.id);
  f.state.backlog = 0;
  f.finish(job.id, done(0));
  await f.tick();
  assert.match(f.drain.autoStatus().reason, /zero pages/);
  assert.deepEqual(f.submissions, [1]);
});

test('auto stops safely if a late submission can never be verified', async () => {
  const f = fixture();
  f.state.late = true;
  f.drain.setAuto(true);
  await f.tick();
  assert.equal((await f.drain.status()).repairLock, 'submitting');
  assert.equal((await f.drain()).status, 409);
  await f.tick(120_000);
  assert.equal(f.drain.autoStatus().enabled, false);
  assert.match(f.drain.autoStatus().reason, /did not confirm/);
  assert.deepEqual(f.submissions, [1]);
});

test('zero atom backlog still drains verified link batches, then stops', async () => {
  let remaining = 30;
  const runs = [];
  const f = fixture({ links: {
    backlog: async () => remaining,
    run: async () => {
      assert.equal(f.interlock.owner, 'extracting-links');
      assert.equal(f.drain.autoStatus().operation, 'links');
      runs.push(remaining);
      remaining = Math.max(0, remaining - 25);
      return true;
    },
    idle: async () => true,
  } });
  f.state.backlog = 0;
  f.drain.setAuto(true);
  await f.tick();
  assert.equal(f.drain.autoStatus().linkBacklog, 5);
  await f.tick();
  assert.deepEqual(runs, [30, 5]);
  assert.deepEqual(f.submissions, []);
  assert.equal(f.drain.autoStatus().enabled, false);
  assert.equal(f.drain.autoStatus().linkBacklog, 0);
});

test('links wait for the exact atom job and switching off lets only the current link batch finish', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let linkRuns = 0;
  const f = fixture({ links: {
    backlog: async () => 10, idle: async () => true,
    run: async () => { linkRuns++; started.resolve(); return release.promise; },
  } });
  f.drain.setAuto(true);
  await f.tick();
  await f.tick();
  assert.equal(linkRuns, 0);
  f.finish(1, done(2));
  f.state.backlog = 2;
  const pending = f.tick();
  await Promise.race([started.promise, pending.then(() => assert.fail('link batch did not start'))]);
  f.drain.setAuto(false);
  assert.equal(f.drain.autoStatus().operation, 'links');
  assert.equal((await f.drain()).status, 409);
  release.resolve(true);
  await pending;
  assert.equal(f.drain.autoStatus().operation, null);
  assert.deepEqual(f.submissions, [1]);
  assert.equal(f.timers.size, 0);
});

test('observed external maintenance blocks both automatic write paths', async () => {
  for (const atomBacklog of [0, 4]) {
    const f = fixture({ links: {
      backlog: async () => 10, idle: async () => false,
      run: async () => assert.fail('must not launch link extraction'),
    } });
    f.state.backlog = atomBacklog;
    f.drain.setAuto(true);
    await f.tick();
    assert.deepEqual(f.submissions, []);
    assert.equal(f.drain.autoStatus().enabled, false);
    assert.match(f.drain.autoStatus().reason, /queued or active maintenance/);
  }
});

test('fresh backlog and exact successful job ordering with no polling lease', async () => {
  const f = fixture();
  assert.equal(f.drain.autoStatus().enabled, false);
  assert.equal(f.drain.setAuto(true).status, 200);
  assert.equal((await f.drain()).status, 409);
  await f.tick();
  assert.deepEqual(f.submissions, [1]);
  assert.equal(f.interlock.owner, null);
  const doctorReads = () => f.calls.filter(([name]) => name === 'run_doctor').length;
  await f.tick();
  assert.equal(doctorReads(), 1);
  assert.deepEqual(f.submissions, [1]);
  f.state.backlog = 2;
  f.finish(1, done(2));
  await f.tick();
  assert.deepEqual(f.submissions, [1, 2]);
  assert.equal(f.drain.autoStatus().backlog, 2);
  assert.equal(doctorReads(), 2);
  f.state.backlog = 0;
  f.finish(2, done(0));
  await f.tick();
  assert.deepEqual(f.submissions, [1, 2]);
  assert.equal(f.drain.autoStatus().enabled, false);
  assert.match(f.drain.autoStatus().reason, /zero|clear/i);
  assert.equal(f.timers.size, 0);
});

test('auto resumes after a transient Doctor failure following a successful drain', async () => {
  const f = fixture();
  f.drain.setAuto(true);
  await f.tick();
  f.finish(1, done(2));
  f.state.doctorUnavailable = true;
  await f.tick();
  assert.equal(f.drain.autoStatus().enabled, true);
  assert.equal(f.drain.autoStatus().atomBacklog, null);
  assert.match(f.drain.autoStatus().reason, /retry/i);
  assert.deepEqual((await f.drain.status()).job, { id: 1, state: 'completed' });
  assert.deepEqual(f.submissions, [1]);
  assert.equal(f.delays.at(-1), 5000);
  // The completed job no longer has a running-job deadline.
  await f.tick(12 * 60_000);
  assert.equal(f.drain.autoStatus().enabled, true);
  assert.deepEqual(f.submissions, [1]);
  f.state.doctorUnavailable = false;
  f.state.backlog = 2;
  await f.tick(10000);
  assert.equal(f.drain.autoStatus().reason, null);
  assert.deepEqual(f.submissions, [1, 2]);
});

test('persistent missing backlog backs off without submitting and Off cancels the retry', async () => {
  const f = fixture();
  f.state.doctorUnavailable = true;
  f.drain.setAuto(true);
  for (const delay of [5000, 10000, 20000, 40000, 60000, 60000]) {
    await f.tick(f.delays.at(-1));
    assert.equal(f.drain.autoStatus().enabled, true);
    assert.equal(f.delays.at(-1), delay);
  }
  assert.deepEqual(f.submissions, []);
  f.drain.setAuto(false);
  assert.equal(f.timers.size, 0);
});

test('a transient job read failure does not stop automatic extraction or queue a duplicate', async () => {
  const f = fixture();
  f.drain.setAuto(true);
  await f.tick();
  f.state.unavailable = true;
  await f.tick();
  assert.equal(f.drain.autoStatus().enabled, true);
  assert.deepEqual(f.submissions, [1]);
  f.state.unavailable = false;
  f.finish(1, done(2));
  f.state.backlog = 2;
  await f.tick();
  assert.deepEqual(f.submissions, [1, 2]);
});

test('repeated job read failures stop without another submission', async () => {
  const f = fixture();
  f.drain.setAuto(true);
  await f.tick();
  f.state.unavailable = true;
  for (let n = 0; n < 3; n++) await f.tick();
  assert.equal(f.drain.autoStatus().enabled, false);
  assert.match(f.drain.autoStatus().reason, /verify/i);
  assert.deepEqual(f.submissions, [1]);
});

test('zero, unknown or ambiguous backlog never submits', async () => {
  for (const change of [
    { backlog: 0 },
    { doctor: { truncated: true, checks: [{ name: 'extract_atoms_backlog', status: 'ok', details: { backlog: 0 } }] } },
    { sources: ['brain', 'other'] },
    { sources: ['other'] },
  ]) {
    const f = fixture();
    Object.assign(f.state, change);
    f.drain.setAuto(true);
    await f.tick();
    assert.equal(f.drain.autoStatus().enabled, change.backlog !== 0);
    assert.deepEqual(f.submissions, []);
  }
});

test('stops for busy queue, daily cap, or repair ownership', async () => {
  const f = fixture();
  const release = f.interlock.reserve('repairing');
  assert.equal(f.drain.setAuto(true).status, 409);
  release();
  f.state.extra = [{ id: 21, name: 'extract-atoms-drain', status: 'paused', created_at: '2026-03-01T12:00:00Z' }];
  f.drain.setAuto(true);
  await f.tick();
  assert.match(f.drain.autoStatus().reason, /pending/i);
  const capped = fixture({ budget: '0.30' });
  capped.drain.setAuto(true);
  await capped.tick();
  capped.finish(1, done(2));
  capped.state.backlog = 2;
  await capped.tick();
  assert.deepEqual(capped.submissions, [1]);
  assert.match(capped.drain.autoStatus().reason, /daily.*cap/i);
  assert.equal(capped.timers.size, 0);
});

test('terminal failure, wrong receipt and no progress stop without a second job', async () => {
  for (const [result, status, reason] of [
    [done(0), 'failed', /failed/i],
    [done(4), 'completed', /progress/i],
    [{ status: 'skipped', deferred: true }, 'completed', /deferred/i],
    [null, 'completed', /verify/i],
  ]) {
    const f = fixture();
    f.drain.setAuto(true);
    await f.tick();
    f.finish(1, result, status);
    await f.tick();
    assert.match(f.drain.autoStatus().reason, reason);
    assert.deepEqual(f.submissions, [1]);
  }
  const f = fixture();
  f.drain.setAuto(true);
  await f.tick();
  f.state.verification = { ...f.jobs.get(1), id: 2, status: 'completed', result: done(0) };
  await f.tick();
  assert.match(f.drain.autoStatus().reason, /verify/i);
  assert.deepEqual(f.submissions, [1]);
});

test('off and shutdown fence submissions waiting for asynchronous queue preflight', async () => {
  for (const shutdown of [false, true]) {
    const f = fixture();
    f.state.queueGate = Promise.withResolvers();
    f.drain.setAuto(true);
    const running = f.tick();
    while (!f.calls.some(([name]) => name === 'get_job_stats')) await Promise.resolve();
    const stopping = shutdown ? f.drain.stop() : f.drain.setAuto(false);
    assert.equal(f.drain.autoStatus().enabled, false);
    await stopping;
    f.state.queueGate.resolve();
    await running;
    assert.deepEqual(f.submissions, []);
    assert.equal(f.interlock.owner, null);
    assert.equal(f.timers.size, 0);
    if (shutdown) assert.equal(f.drain.setAuto(true).status, 503);
  }
});

test('off leaves the exact submitted job intact and clears its next automatic poll', async () => {
  const f = fixture();
  f.drain.setAuto(true);
  await f.tick();
  f.finish(1, null, 'active');
  await f.tick();
  f.drain.setAuto(false);
  assert.equal(f.timers.size, 0);
  assert.deepEqual((await f.drain.status()).job, { id: 1, state: 'running' });
  assert.equal(f.jobs.get(1).status, 'active');
  assert.deepEqual(f.submissions, [1]);
});

test('fresh per-source progress and verified job page counts allow another bounded batch', async () => {
  const f = fixture();
  f.state.sources = ['brain', 'other'];
  const report = (target, other) => ({ checks: [{
    name: 'extract_atoms_backlog', status: 'warn', details: {
      backlog: target + other, backlog_by_source: [
        { source_id: 'brain', backlog: target }, { source_id: 'other', backlog: other },
      ],
    },
  }] });
  f.state.doctor = report(4, 3);
  f.drain.setAuto(true);
  await f.tick();
  // Page arrivals mask progress in the fresh count, but the verified
  // job reports fewer pages remaining than the pre-submission count.
  f.state.doctor = report(4, 5);
  f.finish(1, done(3));
  await f.tick();
  assert.deepEqual(f.submissions, [1, 2]);
  f.state.doctor = report(0, 5);
  f.finish(2, done(0));
  await f.tick();
  assert.deepEqual(f.submissions, [1, 2]);
  assert.match(f.drain.autoStatus().reason, /other sources/i);
});

test('fresh queue checks override an idle UI cache after the previous job completes', async () => {
  const f = fixture();
  assert.equal((await f.drain.status()).repairLock, 'clear');
  f.drain.setAuto(true);
  await f.tick();
  f.finish(1, done(2));
  f.state.backlog = 2;
  f.state.extra = [{ ...f.jobs.get(1), id: 21, queue: 'elsewhere', status: 'active' }];
  await f.tick();
  assert.deepEqual(f.submissions, [1]);
  assert.match(f.drain.autoStatus().reason, /pending/i);
});

test('shutdown settles an already-started submission and preserves its confirmed receipt', async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const f = fixture({ execute: (_file, args) => { started.resolve(args.at(-1)); return response.promise; } });
  f.drain.setAuto(true);
  const running = f.tick();
  const key = await started.promise;
  const stopping = f.drain.stop();
  assert.equal(f.drain.autoStatus().enabled, false);
  assert.equal(f.interlock.owner, 'submitting');
  const job = {
    id: 1, name: 'extract-atoms-drain', status: 'waiting', queue: 'default',
    created_at: '2026-03-01T12:00:00Z', data: { sourceId: 'brain', window: 120 },
    max_attempts: 1, timeout_ms: 600000, idempotency_key: key,
  };
  f.jobs.set(1, job);
  response.resolve({ stdout: JSON.stringify(job) });
  await Promise.all([stopping, running]);
  assert.equal(f.interlock.owner, null);
  assert.equal(f.timers.size, 0);
  assert.deepEqual((await f.drain.status()).job, { id: 1, state: 'queued' });
});

test('the automatic poll deadline stops a stuck job without cancelling it', async () => {
  const f = fixture();
  f.drain.setAuto(true);
  await f.tick();
  await f.tick(12 * 60_000);
  assert.match(f.drain.autoStatus().reason, /timed out/i);
  assert.equal(f.jobs.get(1).status, 'waiting');
  assert.equal(f.timers.size, 0);
});
