import test from 'node:test';
import assert from 'node:assert/strict';
import { createLinkExtraction } from './link-extraction.mjs';

const preview = { action: 'extract_stale_dry_run', stale_pages: 30, actionable: 30, held: 2,
  mention_due_pages: 0, selected_stale_pages: 25, selected_mention_due_pages: 0, limit: 25, complete: true };
const receipt = { action: 'extract_stale_done', pages_processed: 25, stale_remaining: 5, complete: true };
const status = { complete: true, queue: { active: 0, waiting: 0 }, locks: [] };
const output = value => ({ stdout: JSON.stringify(value) });

function fixture(data = {}) {
  const calls = [];
  const links = createLinkExtraction('/fixture/gbrain', 'brain', async (file, args, options) => {
    calls.push(args);
    assert.equal(file, '/fixture/gbrain');
    assert.equal(options.shell, false);
    assert.ok(options.env?.PATH.split(':').includes('/Users/laurent/.bun/bin'), 'link CLI must find Bun under launchd');
    return output(args[0] === 'status' ? data.status ?? status : args.includes('--dry-run') ? data.preview ?? preview : data.receipt ?? receipt);
  });
  return { links, calls };
}

test('link extraction uses bounded source-scoped CLI commands and validates the completion receipt', async () => {
  const { links, calls } = fixture();
  assert.equal(await links.backlog(AbortSignal.timeout(100)), 30);
  assert.equal(await links.idle(AbortSignal.timeout(100)), true);
  assert.equal(await links.run(), true);
  assert.deepEqual(calls, [
    ['extract', '--stale', '--source-id', 'brain', '--limit', '25', '--dry-run', '--json'],
    ['status', '--json'],
    ['extract', '--stale', '--source-id', 'brain', '--limit', '25', '--json'],
  ]);
});

test('fails closed on partial diagnostics, active cycles and content failures without exposing payloads', async () => {
  assert.equal(await fixture({ preview: { ...preview, complete: false } }).links.backlog(AbortSignal.timeout(100)), null);
  assert.equal(await fixture({ status: { ...status, locks: [{ id: 'gbrain-cycle:brain' }] } }).links.idle(AbortSignal.timeout(100)), false);
  assert.equal(await fixture({ status: { ...status, queue: { active: 0, waiting: 1 } } }).links.idle(AbortSignal.timeout(100)), false);
  assert.equal(await fixture({ receipt: { ...receipt, failed: 1, failures: [{ source: 'private' }] } }).links.run(), false);
});

test('managed extraction reports pending work separately from read completeness', async () => {
  const pending = { ...preview, complete: false, actionable: 0, attendance_blocked: 0,
    stale_pages: 0, selected_stale_pages: 0, mention_due: 30, mention_due_pages: 30, selected_mention_due_pages: 25 };
  assert.equal(await fixture({ preview: pending }).links.backlog(), 30);
  assert.equal(await fixture({ preview: { ...pending, mention_due: null } }).links.backlog(), null);
  const batch = { ...receipt, complete: false, actionable: 0, attendance_blocked: 0, held: 0,
    pages_processed: 0, stale_remaining: 5, mention_due: 5,
    mention_pages: 25, mention_due_remaining: 5, mention_state: 'pending' };
  assert.equal(await fixture({ receipt: batch }).links.run(), true);
  assert.equal(await fixture({ receipt: { ...batch, mention_failed: 1 } }).links.run(), false);
});
