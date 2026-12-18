import test from 'node:test';
import assert from 'node:assert/strict';
import { createContradictionCheck } from './contradiction-check.mjs';

const runId = '2026-12-15T12-34-56.789Z';
const report = { schema_version: 1, run_status: 'ok', run_id: runId, queries_evaluated: 2 };

test('contradiction check bounds the process and requires matching scoped verification', async () => {
  const verification = [];
  const verify = async (id, signal) => {
    verification.push([id, signal.aborted]);
    return false;
  };
  const check = createContradictionCheck(process.execPath, verify, async (cli, args, options) => {
    assert.equal(cli, process.execPath);
    assert.deepEqual(args.slice(-6), ['--from-capture', '--limit', '3', '--budget-usd', '0.25', '--json']);
    assert.equal(options.timeout, 90_000);
    assert.equal(options.killSignal, 'SIGKILL');
    return { stdout: JSON.stringify(report) };
  });
  const first = check.start();
  assert.equal(first.status, 202);
  assert.equal(check.start().status, 409);
  await first.done;
  assert.equal(check.status().state, 'unverified');
  assert.deepEqual(verification, [[runId, false]]);
});

test('contradiction check handles invalid output and unavailable CLI without a verification call', async () => {
  const missing = createContradictionCheck('relative-gbrain', assert.fail, assert.fail);
  assert.equal(missing.start().status, 503);
  for (const [stdout, state] of [['private stdout', 'unverified'], [JSON.stringify({ ...report, run_status: 'judge_failed' }), 'failed']]) {
    const check = createContradictionCheck(process.execPath, assert.fail, async () => ({ stdout }));
    await check.start().done;
    assert.equal(check.status().state, state);
    assert.doesNotMatch(JSON.stringify(check.status()), /private/);
  }
});
