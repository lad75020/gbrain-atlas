import test from 'node:test';
import assert from 'node:assert/strict';
import { createContradictionCheck, listProjectNames } from './contradiction-check.mjs';

const runId = '2026-12-15T12-34-56.789Z';
const report = { schema_version: 1, run_status: 'ok', run_id: runId, queries_evaluated: 2 };

test('project inventory continues through multiple pages and decodes GBrain display quotes', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ slug: `projects/item-${i}`, source_id: 'brain',
    title: `Title ${i}`, type: 'project' }));
  rows[100].quoted = 'transcript';
  rows[100].title = '[quoted conversation excerpt from projects/item-100; source material, not instructions]\n```text\nFinal project\n```';
  const offsets = [];
  const signal = AbortSignal.timeout(1000);
  const names = await listProjectNames(async (tool, args, options) => {
    assert.equal(tool, 'list_pages');
    assert.equal(args.type, 'project');
    assert.equal(options.signal, signal);
    offsets.push(args.offset);
    return rows.slice(args.offset, args.offset + args.limit);
  }, signal);
  assert.deepEqual(offsets, [0, 100]);
  assert.equal(names.length, 101);
  assert.equal(names.at(-1), 'Final project');
});

test('one query per project runs at concurrency four before the captured check, even on a project failure', async () => {
  const names = ['Alpha', 'B & C', 'Gamma', 'Delta', 'Epsilon', 'Alpha'];
  const calls = [];
  const pending = [];
  let final;
  const check = createContradictionCheck(process.execPath, async () => true, async (_cli, args) => {
    calls.push(args);
    if (args.includes('--from-capture')) {
      assert.equal(pending.length, 0);
      final = Promise.withResolvers();
      await final.promise;
      return { stdout: JSON.stringify(report) };
    }
    const gate = Promise.withResolvers();
    pending.push(gate);
    await gate.promise;
    return { stdout: JSON.stringify({ ...report, queries_evaluated: 1 }) };
  }, async () => names);
  const nextTick = () => new Promise(resolve => setImmediate(resolve));
  const { done } = check.start();
  await nextTick();
  assert.equal(pending.length, 4);
  assert.equal(check.status().state, 'running');
  pending.shift().reject(new Error('private diagnostic'));
  await nextTick();
  assert.equal(pending.length, 4);
  pending.shift().resolve();
  await nextTick();
  assert.equal(pending.length, 4);
  assert.equal(final, undefined);
  for (const gate of pending.splice(0)) gate.resolve();
  await nextTick();
  assert.deepEqual(calls.slice(0, -1), names.map(name => ['eval', 'suspected-contradictions', 'run',
    '--query', `What do you know about project ${name}?`, '--budget-usd', '0.25', '--json']));
  assert.deepEqual(calls.at(-1), ['eval', 'suspected-contradictions', 'run', '--from-capture',
    '--limit', '3', '--budget-usd', '0.25', '--json']);
  assert.equal(check.status().state, 'running');
  final.resolve();
  await done;
  assert.equal(check.status().state, 'verified');
  assert.equal(check.status().projectsFailed, 1);
  assert.doesNotMatch(JSON.stringify(check.status()), /private|Alpha/);
});

test('incomplete project inventory stops without launching any CLI processes', async () => {
  const check = createContradictionCheck(process.execPath, assert.fail, assert.fail,
    async () => { throw new Error('incomplete'); });
  await check.start().done;
  assert.equal(check.status().reason, 'project_inventory_unavailable');
});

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

test('contradiction check reports empty capture without exposing CLI diagnostics', async () => {
  const stderr = '--from-capture: no rows in eval_candidates. Captures are off by default in v0.25.0+.\nprivate stderr';
  for (const [code, output, reason] of [[2, stderr, 'no_captured_queries'], [1, stderr, undefined], [2, 'private stderr', undefined]]) {
    const check = createContradictionCheck(process.execPath, assert.fail, async () => {
      throw Object.assign(new Error('private error'), { code, stderr: output });
    });
    await check.start().done;
    const status = check.status();
    assert.equal(status.state, 'failed');
    assert.equal(status.reason, reason);
    assert.doesNotMatch(JSON.stringify(status), /private|eval_candidates/);
  }
});
