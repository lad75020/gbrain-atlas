import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBatchStore, readBatchFindings, recordReport } from './contradiction-batch.mjs';

const run = '2026-12-19T13-00-00.000Z';
const project = { slug: 'projects/example', sourceId: 'brain' };
const side = n => ({ slug: `notes/n${n}`, chunk_id: n, text: `Evidence ${n}` });
const finding = (a, b) => ({ a: side(a), b: side(b), severity: 'high', verdict: 'contradiction', axis: 'Private raw axis' });
const report = findings => ({ run_id: run, per_query: [{ query: 'Private query', contradictions: findings }] });

function reader({ hide = 0, change = 0 } = {}) {
  return async (op, args) => {
    if (op === 'sources_list') return { sources: [{ id: 'brain' }] };
    if (op === 'get_page') return { slug: project.slug, source_id: 'brain', title: 'Example' };
    assert.equal(op, 'assemble_evidence');
    return { results: args.hits.filter(x => x.chunk_id !== hide).map(x => ({ ...x,
      chunk_text: x.chunk_id === change ? 'Changed' : side(x.chunk_id).text,
    })) };
  };
}

test('durable latest batch groups reordered duplicates, keeps provenance, pages and rechecks evidence', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'atlas-contradiction-test-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'batch.json');
  const store = createBatchStore(path);
  const batch = { id: '87fa8897-33cc-4000-8000-111111111111', startedAt: '2026-12-19T13:00:00.000Z',
    finishedAt: '2026-12-19T13:01:00.000Z', projectsTotal: 2, runs: [
      recordReport(report(Array.from({ length: 22 }, (_, i) => finding(1, i + 2))), project, 'ok'),
      recordReport(report([finding(2, 1)]), null, 'ok'),
      recordReport(null, project, 'failed'),
    ] };
  store.save(batch);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(path, 'utf8'), /Private|Evidence 1/);
  const loaded = createBatchStore(path).load();
  const first = await readBatchFindings(loaded, reader(), {}, AbortSignal.timeout(2000));
  assert.equal(first.value.findings.length, 20);
  assert.equal(first.value.batch.incomplete, true);
  assert.ok(first.value.findings.every(f => f.projects[0].title === 'Example'));
  assert.equal(first.value.findings.filter(f => f.captured).length, 1);
  const next = await readBatchFindings(loaded, reader({ hide: 1 }), { cursor: first.value.batch.next }, AbortSignal.timeout(2000));
  assert.equal(next.value.findings.length, 0);
  assert.equal(next.value.batch.evidenceUnavailable, true);
  assert.equal(next.value.batch.next, null);
  const filtered = await readBatchFindings(loaded, reader(), { slug: 'notes/n23', severity: 'high' }, AbortSignal.timeout(2000));
  assert.equal(filtered.value.findings.length, 1);
  const changed = await readBatchFindings(loaded, reader({ change: 23 }), { slug: 'notes/n23' }, AbortSignal.timeout(2000));
  assert.equal(changed.value.findings.length, 0);
  assert.equal(changed.value.batch.evidenceUnavailable, true);
  const interrupted = await readBatchFindings({ ...loaded, finishedAt: undefined }, reader(), {}, AbortSignal.timeout(2000));
  assert.equal(interrupted.value.batch.incomplete, true);
  assert.ok(interrupted.value.batch.next);
  assert.equal((await readBatchFindings({ ...loaded, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, reader(),
    { cursor: first.value.batch.next }, AbortSignal.timeout(2000))).state, 'invalid');
});

test('active take findings require the live scoped claim and exact page id', async () => {
  const raw = { ...finding(1, 2), b: { slug: 'notes/decision', take_id: 17, take_row_num: 2, text: 'Claim' } };
  const batch = { id: '87fa8897-33cc-4000-8000-111111111111', finishedAt: '2026-12-19T13:01:00Z',
    projectsTotal: 0, runs: [recordReport(report([raw]), null, 'ok')] };
  const read = async (pageId, active) => readBatchFindings(batch, async (op, args) => {
    if (op === 'takes_list') return [{ id: 17, page_slug: 'notes/decision', page_id: 555,
      row_num: 2, claim: 'Claim', active }];
    if (op === 'get_page') return { id: pageId, slug: args.slug, source_id: args.source_id };
    return reader()(op, args);
  }, {}, AbortSignal.timeout(2000));
  assert.equal((await read(555, true)).value.findings[0].b.take_id, 17);
  assert.equal((await read(333, true)).value.findings.length, 0);
  assert.equal((await read(555, false)).value.findings.length, 0);
});
