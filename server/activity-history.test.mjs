import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { activityRange } from './activity.mjs';
import { createActivityHistory } from './activity-history.mjs';

const now = () => Date.parse('2026-03-04T12:00:00Z');
const range = (start, end = start, field) => activityRange(start, end, field);
const page = (date, slug = 'one') => ({ slug, source_id: 'brain', type: 'note', created_at: date, updated_at: date });
const day = (date, count) => ({ date, counts: count ? [{ type: 'note', count }] : [] });

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-activity-history-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return join(dir, 'history.json');
}

test('history replays completed days and zeros after restart, then reads only the missing tail', async t => {
  const path = await setup(t);
  const first = createActivityHistory(path, { now });
  const saved = [day('2026-03-01', 1), day('2026-03-02', 0)];
  await first(async () => [page('2026-03-01')], range('2026-03-01', '2026-03-02'));
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).updated, saved);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const reopened = createActivityHistory(path, { now });
  assert.deepEqual((await reopened(() => assert.fail('cached dates must not reach MCP'), range('2026-03-01', '2026-03-02'))).days, saved);
  const events = [];
  const rows = await reopened(async (name, args) => {
    assert.equal(name, 'list_pages');
    assert.equal(args.updated_after, '2026-03-02T23:59:59.999Z');
    assert.deepEqual(events, [saved]);
    return [page('2026-03-04'), page('2026-03-03', 'two')];
  }, range('2026-03-01', '2026-03-04'), undefined, ({ days }) => events.push(days));
  assert.deepEqual(rows.days, [...saved, day('2026-03-03', 1), day('2026-03-04', 1)]);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).updated.at(-1), { ...day('2026-03-04', 1), provisional: true });
  const refresh = [];
  await reopened(async () => [], range('2026-03-04'), undefined, ({ days }) => refresh.push(...days));
  assert.deepEqual(refresh, [day('2026-03-04', 1), day('2026-03-04', 0)]);
  const tomorrow = createActivityHistory(path, { now: () => Date.parse('2026-03-05T00:00:00Z') });
  await tomorrow(async () => [page('2026-03-04')], range('2026-03-04'));
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).updated.at(-1), day('2026-03-04', 1));
  await reopened(async () => [], range('2026-03-01', '2026-03-02', 'created'));
  assert.equal(JSON.parse(await readFile(path, 'utf8')).created[0].counts.length, 0);
});

test('interrupted backfills leave saved dates intact and never cache partial days', async t => {
  const path = await setup(t);
  const history = createActivityHistory(path, { now });
  await history(async () => [], range('2026-03-01'));
  const before = await readFile(path, 'utf8');
  const batches = [];
  await assert.rejects(history(async (_name, { offset }) => {
    if (offset) throw Error('upstream interrupted');
    return Array.from({ length: 100 }, (_, i) => page('2026-03-02', `${i}`));
  }, range('2026-03-01', '2026-03-03'), undefined, ({ days }) => batches.push(days)), /upstream interrupted/);
  assert.deepEqual(batches, [[day('2026-03-01', 0)], [day('2026-03-02', 100)]]);
  assert.equal(await readFile(path, 'utf8'), before);
});

test('invalid history is rebuilt and simultaneous ranges merge without losing days', async t => {
  const path = await setup(t);
  await writeFile(path, '{broken', { mode: 0o600 });
  const warnings = [];
  const history = createActivityHistory(path, { now, warn: (...args) => warnings.push(args) });
  await Promise.all(['2026-03-01', '2026-03-02'].map(date => history(async () => [page(date)], range(date))));
  assert.ok(warnings.length);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).updated, [day('2026-03-01', 1), day('2026-03-02', 1)]);
});
