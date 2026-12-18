import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceReview } from './evidence-review.mjs';

const conflict = { mode: 'conflicts', slug: 'people/example', sourceId: 'brain' };
const stored = { mode: 'contradictions' };
const date = '2026-12-12T00:00:00.000Z';
const run = { run_id: '2026-12-12T00-00-00.000Z', ran_at: date, total_visible: 0, contradictions: [] };
const reply = value => ({ tools: async () => new Set(['find_conflicts', 'find_contradictions']), call: async () => value });

test('evidence rejects invalid input before touching the selected transport', async () => {
  for (const query of [
    { ...conflict, slug: '../secret' }, { ...conflict, sourceId: '__all__' }, { ...conflict, severity: 'high' },
    { ...stored, sourceId: 'brain' }, { ...stored, slug: 'x'.repeat(301) },
    { ...stored, severity: 'urgent' }, { ...stored, min_trust: 'other' }, { mode: 'probe' },
  ]) assert.equal((await evidenceReview(null, query)).state, 'invalid');
  assert.equal((await evidenceReview(null, stored, undefined, {})).state, 'invalid');
});

test('evidence requires an advertised tool and suppresses raw refusal and unscoped report contents', async () => {
  assert.equal((await evidenceReview({ tools: async () => new Set(), call: assert.fail }, stored)).state, 'unavailable');
  for (const raw of [
    { code: 'permission_denied', message: 'private explanation', fix: { argv: ['gbrain', 'private'] } },
    { ...run, total_in_run: 1 }, { contradictions: [], note: 'This connection names no readable source.' },
    { ...run, total_visible: 1, contradictions: [{ axis: 'hidden', severity: 'high', a: {}, b: {} }] },
  ]) {
    const result = await evidenceReview(reply(raw), stored);
    assert.equal(result.state, 'unavailable');
    assert.deepEqual(Object.keys(result), ['state', 'message']);
  }
  assert.equal((await evidenceReview(reply(run), stored)).state, 'empty');
  const none = await evidenceReview(reply({ contradictions: [],
    note: 'No probe runs in the last 30 days; run `gbrain eval suspected-contradictions` first.' }), stored);
  assert.deepEqual(none, { state: 'no_run' });
});

test('conflicts require matching identity and flag display caps on values and excerpts', async () => {
  const cite = { source_id: 'brain', page_slug: conflict.slug, paragraph_id: 'p-1234', anchor: conflict.slug + '#p-1234',
    fact_id: null, timeline_id: null, event_ts: date, quote: 'x'.repeat(550), commands: ['secret'] };
  const group = { kind: 'text', attribute: 'location', values: Array.from({ length: 14 }, (_, i) =>
    ({ value: 'City ' + i, newest_event_ts: date, change_cue: false, citations: [cite] })) };
  const raw = { protocol_version: 1, found: true, slug: conflict.slug, truncated: false,
    entity: { slug: conflict.slug, source_id: 'brain', title: 'Example', page: true },
    conflicts: [group], scanned: { pages: 1, paragraphs: 2, facts: 0 } };
  const result = await evidenceReview(reply(raw), conflict);
  assert.equal(result.state, 'ready');
  assert.equal(result.value.truncated, true);
  assert.equal(result.value.groups[0].values.length, 12);
  assert.equal(result.value.groups[0].values[0].citations[0].quote.length, 500);
  assert.doesNotMatch(JSON.stringify(result), /secret|commands/);
  assert.equal((await evidenceReview(reply(raw), { ...conflict, sourceId: 'other' })).state, 'unavailable');
  cite.source_id = 'other';
  assert.equal((await evidenceReview(reply(raw), conflict)).state, 'unavailable');
});
