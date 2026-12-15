import test from 'node:test';
import assert from 'node:assert/strict';
import { createAtomBacklog, createOperationsHealth } from './operations-health.mjs';
import { budgetCheck, drainJobs } from './drain-health.mjs';

const day = Date.parse('2026-03-01T00:00:00Z');

test('one acknowledged drain warning is hidden without masking flagged pages or a newer warning', async () => {
  const dismissed = new Date(day).toISOString();
  let at = dismissed;
  const read = createOperationsHealth(async tool => {
    if (tool === 'list_jobs') return [{ id: 21, name: 'extract-atoms-drain', status: 'completed', created_at: at,
      result: { phase: 'extract_atoms', failure_count: 12 } }];
    if (tool === 'quarantine_list') return { count: 1, truncated: true };
    return null;
  }, { now: () => day, dismissedExtractionAt: dismissed });
  const first = await read();
  assert.equal(first.pages.extractionFailures.state, 'inactive');
  assert.equal(first.pages.extractionFailures.count, undefined);
  assert.equal(first.pages.flagged.count, 1);
  at = new Date(day + 1000).toISOString();
  read.invalidate();
  assert.equal((await read()).pages.extractionFailures.count, 12);
});

test('job history accepts a valid last-row cursor without treating the window as complete', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    id: 100 - i, name: 'extract-atoms-drain', status: 'completed', created_at: new Date(day).toISOString(),
  }));
  const marker = { truncated: true, next_cursor: '1772323200000000:1' };
  Object.assign(rows[99], marker);
  const history = drainJobs(rows);
  assert.equal(history?.length, 100);
  assert.equal(budgetCheck(history, day, 333, 'fixture cap').lowerBound, true);
  assert.equal(drainJobs(rows.slice(98)), null);
  assert.equal(drainJobs(rows.map((row, i) => i === 99 ? { ...row, next_cursor: 'invalid' } : row)), null);
});

test('backlog works with a slow focused Doctor check without requesting the full report', async () => {
  const backlog = createAtomBacklog(async (tool, args, { signal }) => {
    assert.equal(tool, 'run_doctor');
    if (args.only?.[0] !== 'extract_atoms_backlog') return null;
    await new Promise(resolve => setTimeout(resolve, 10));
    signal.throwIfAborted();
    return { checks: [{ name: 'extract_atoms_backlog', status: 'warn', details: { backlog: 12 } }] };
  });
  assert.equal(await backlog(), 12);
});

test('manual backlog review bypasses the poll cache without submitting extraction', async () => {
  let reads = 0;
  const backlog = createAtomBacklog(async (tool, args) => {
    assert.equal(tool, 'run_doctor');
    assert.deepEqual(args, { only: ['extract_atoms_backlog'] });
    return { checks: [{ name: 'extract_atoms_backlog', status: 'ok', details: { backlog: ++reads } }] };
  }, { now: () => day });
  assert.equal(await backlog(), 1);
  assert.equal(await backlog(), 1);
  assert.deepEqual(await Promise.all([backlog({ fresh: true }), backlog({ fresh: true })]), [2, 2]);
  assert.equal(await backlog(), 2);
});

test('live backlog shares concurrent reads, refreshes after five seconds, and distinguishes zero from unavailable', async () => {
  let now = day;
  let reads = 0;
  let value = 12;
  const backlog = createAtomBacklog(async tool => {
    assert.equal(tool, 'run_doctor');
    reads++;
    if (value === null) throw new Error('unavailable');
    return { checks: [{ name: 'extract_atoms_backlog', status: 'ok', details: { backlog: value } }] };
  }, { now: () => now });
  assert.deepEqual(await Promise.all([backlog(), backlog()]), [12, 12]);
  value = 5;
  now += 4999;
  assert.equal(await backlog(), 12);
  assert.equal(reads, 1);
  now++;
  assert.equal(await backlog(), 5);
  value = 0;
  now += 5000;
  assert.equal(await backlog(), 0);
  value = null;
  now += 5000;
  assert.equal(await backlog(), null);
  assert.equal(reads, 4);
});

test('operations cache uses separate success and failure TTLs and expires at UTC midnight', async () => {
  let now = day + 1000;
  let rounds = 0;
  let denied = true;
  const replies = {
    get_brain_identity: { engine: 'postgres' },
    get_health: { stale_pages: 0, missing_embeddings: 0, migrations: { pending: [], partial: [], wedged: [] } },
    get_status_snapshot: { sync: { sources: [], unacknowledged_failures: 0 } },
    run_doctor: { checks: [
      { name: 'extract_atoms_backlog', status: 'ok', details: { backlog: 0, pack_declares_phase: true } },
      { name: 'links_extraction_lag', status: 'ok', details: { stale: 0 } },
      { name: 'schema_version', status: 'ok' },
    ] },
    get_job_stats: { wedged: false },
    list_jobs: [],
    quarantine_list: { count: 0, truncated: false },
  };
  const read = createOperationsHealth(async name => {
    if (name === 'get_brain_identity') rounds++;
    if (name === 'get_job_stats' && denied) throw Error('fixture error');
    return replies[name];
  }, { now: () => now, budget: '0' });
  assert.equal((await read()).queue.state, 'unknown');
  denied = false;
  now += 9000;
  assert.equal((await read()).queue.state, 'unknown');
  now += 1000;
  const healthy = await read();
  assert.equal(healthy.queue.state, 'healthy');
  assert.equal(healthy.drain.applicability.state, 'inactive');
  assert.equal(healthy.drain.budget.cap, 0);
  now += 59000;
  assert.equal(await read(), healthy);
  now += 1000;
  await read();
  now = day + 86_399_000;
  await read();
  now += 1000;
  await read();
  assert.equal(rounds, 5);
});

test('missing tool results hit the deadline without masking independent reads', async () => {
  const read = createOperationsHealth(name => name === 'get_brain_identity'
    ? Promise.resolve({ engine: 'postgres' })
    : new Promise(() => {}), { now: () => day, deadlineMs: 20 });
  const keepAlive = setInterval(() => {}, 100);
  try {
    const report = await read();
    assert.equal(report.engine.state, 'healthy');
    assert.equal(report.queue.state, 'unknown');
    assert.equal(report.drain.latest.state, 'unknown');
  } finally {
    clearInterval(keepAlive);
  }
});

test('submission counts use the UTC cutoff and keep extraction outcomes distinct from job failures', async () => {
  const job = (id, created_at, status, extra = {}) => ({ id, name: 'extract-atoms-drain', status, created_at, ...extra });
  const midnight = new Date(day).toISOString();
  const newer = new Date(day + 1000).toISOString();
  const older = new Date(day - 1).toISOString();
  const jobs = [
    job(3, newer, 'dead', { error_text: 'private error',
      idempotency_key: 'autopilot-extract-atoms-drain:private-id:2026-03-01' }),
    job(2, midnight, 'completed', { result: { phase: 'extract_atoms', failure_count: 2, omitted_failure_count: 1,
      failures: [{ reason: 'malformed model output: private result' }] } }),
    ...Array.from({ length: 98 }, (_, index) => job(index + 4, older, 'failed')),
  ];
  const read = createOperationsHealth(async name => name === 'list_jobs' ? jobs : null, { now: () => day + 2000 });
  const { drain, pages } = await read();
  assert.equal(drain.budget.count, 2);
  assert.equal(drain.budget.lowerBound, false);
  assert.equal(drain.latest.origin, 'Automatic');
  assert.equal(drain.latest.state, 'danger');
  assert.equal(pages.extractionFailures.count, 2);
  assert.deepEqual(pages.extractionFailures.counts, { malformed: 1 });
  assert.equal(pages.extractionFailures.malformedLowerBound, true);
  assert.doesNotMatch(JSON.stringify({ drain, pages }), /private/);
});

test('a deferred drain is not reported healthy and managed malformed results are recognized', async () => {
  const jobs = [{
    id: 1, name: 'extract-atoms-drain', status: 'completed', created_at: new Date(day).toISOString(),
    result: { status: 'skipped', deferred: true },
  }, {
    id: 2, name: 'extract-atoms-drain', status: 'completed', created_at: new Date(day - 1).toISOString(),
    result: { phase: 'extract_atoms', failure_count: 1, omitted_failure_count: 0,
      failures: [{ reason: 'The accepted atom extraction produced malformed output.' }] },
  }];
  const read = createOperationsHealth(async name => name === 'list_jobs' ? jobs : null, { now: () => day });
  const report = await read();
  assert.equal(report.drain.latest.state, 'active');
  assert.deepEqual(report.pages.extractionFailures.counts, { malformed: 1 });
});

test('total diagnostics outage is red without attributing it to PostgreSQL', async () => {
  const read = createOperationsHealth(async () => { throw Error('private upstream error'); }, { now: () => day });
  const report = await read();
  assert.equal(report.engine.state, 'danger');
  assert.match(report.engine.message, /MCP connection/);
  assert.equal(report.sync.freshness.state, 'unknown');
  assert.doesNotMatch(JSON.stringify(report), /private/);
});
