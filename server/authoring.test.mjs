import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { completeMarkdown, createAuthoring, inspectPage, writeOutcome } from './authoring.mjs';

const slug = 'notes/page', sourceId = 'brain';
const revision = randomUUID();
const content = '---\ntitle: Page\n---\nVisible\n';
const base = {
  slug, source_id: sourceId, revision, content, title: 'Page', type: 'note', compiled_truth: 'Visible',
  timeline: '', frontmatter: { captured_at: 'timestamp' }, tags: [],
};
const digest = compiled_truth => createHash('sha256').update(JSON.stringify({
  title: 'Page', type: 'note', compiled_truth, timeline: '', frontmatter: {}, tags: [],
})).digest('hex');

function fake(responses) {
  const calls = [];
  const brain = {
    async tools() { return new Set(Object.keys(responses)); },
    async call(name, args) {
      calls.push({ name, args });
      return responses[name](args);
    },
  };
  return { calls, brain, authoring: createAuthoring(brain) };
}

test('replacement fails closed on hidden text, partial bodies, protected fences and stale revisions', async () => {
  const exact = { ...base, content_hash: digest('Visible') };
  assert.equal(completeMarkdown(exact, slug, sourceId), true);
  for (const page of [
    { ...exact, content_hash: digest('Visible and hidden') },
    { ...exact, truncated: true }, { ...exact, resolved_slug: slug },
    { ...exact, quoted: 'transcript' }, { ...exact, file_held: {} },
    { ...exact, content: content + '<!--- gbrain:facts:begin -->' },
  ]) assert.equal(completeMarkdown(page, slug, sourceId), false);

  let page = exact;
  const { calls, authoring } = fake({
    get_page: () => page,
    put_page: args => ({ state: 'committed', request_id: args.request_id, revision: randomUUID() }),
  });
  const body = { slug, sourceId, revision, content: content.replace('Visible', 'Replacement'), requestId: randomUUID() };
  assert.equal((await authoring.mutate('replace', { ...body, revision: randomUUID() })).state, 'conflict');
  page = { ...page, content_hash: digest('Visible and hidden') };
  assert.equal((await authoring.mutate('replace', body)).state, 'conflict');
  page = exact;
  assert.equal((await authoring.mutate('replace', body)).state, 'committed');
  assert.deepEqual(calls.filter(call => call.name === 'put_page'), [{ name: 'put_page', args: {
    slug, source_id: sourceId, content: body.content, expected_revision: revision, request_id: body.requestId,
    refuse_lowering: true, wait_ms: 5000,
  } }]);
});

test('inspector uses an exact tags projection and independent source-qualified timeline', async () => {
  const { calls, brain } = fake({
    get_page: () => ({ ...base, source_id: 'other', body: 'none', tags: ['private twin'] }),
    get_tags: () => assert.fail('slug-only get_tags may combine sources'),
    get_timeline: () => [{ date: '2026-01-01', summary: 'Timeline entry' }],
  });
  const result = await inspectPage(brain, { slug, sourceId });
  assert.equal(result.tags.state, 'unavailable');
  assert.equal(result.timeline.value[0].summary, 'Timeline entry');
  assert.deepEqual(calls[1].args, { slug, source_id: sourceId, limit: 100 });
});

test('write receipts preserve pending and unknown outcomes', () => {
  const requestId = randomUUID();
  const receipt = { request_id: requestId, state: 'queued', retry_after_ms: 1000 };
  for (const value of [
    { code: 'write_pending', message: 'Accepted', write_request: receipt },
    { status: 'pending', request_id: requestId, receipt, deferred: {} },
  ]) assert.equal(writeOutcome(value, requestId).state, 'pending');
  assert.equal(writeOutcome({ receipt: { ...receipt, state: 'committed' }, revision }, requestId).state, 'committed');
  assert.equal(writeOutcome({ status: 'saved', revision }, requestId).state, 'unknown');
  assert.equal(writeOutcome({ ...receipt, request_id: randomUUID() }, requestId).state, 'unknown');
});

test('batch preview binds content and explicit commit consumes it even when the response is lost', async () => {
  const { calls, authoring } = fake({ put_pages: () => { throw new Error('transport disconnected'); } });
  const pages = [{ slug, content }];
  assert.equal((await authoring.mutate('batchPreview', { sourceId, pages: [{ ...pages[0], drop_timeline: true }] })).state, 'invalid');
  const preview = await authoring.mutate('batchPreview', { sourceId, pages });
  assert.equal(preview.state, 'preview');
  assert.equal(calls.length, 0);
  assert.equal((await authoring.mutate('batchCommit', { previewId: preview.previewId, pages: [] })).state, 'invalid');
  assert.equal((await authoring.mutate('batchCommit', { previewId: preview.previewId })).state, 'unknown');
  assert.equal((await authoring.mutate('batchCommit', { previewId: preview.previewId })).state, 'invalid');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, { request_id: preview.previewId, source_id: sourceId, pages, refuse_lowering: true, wait_ms: 5000 });
});

test('append sends only tail text, keeps its UUID on ambiguous delivery, and rejects a moved tail', async () => {
  const requestId = randomUUID(), tailHash = '1'.repeat(64);
  const { calls, authoring } = fake({
    get_page: () => ({ slug, source_id: sourceId, revision, body: 'none', truncated: true,
      size: { tail_region: 'timeline', tail_sha256: tailHash } }),
    append_page: () => { throw new Error('reply was lost'); },
    get_write_request: args => ({ request_id: args.request_id, state: 'committed', revision: randomUUID() }),
  });
  const body = { slug, sourceId, revision, requestId, content: 'New tail text', tailHash };
  assert.equal((await authoring.mutate('append', { ...body, tailHash: '2'.repeat(64) })).state, 'conflict');
  const unknown = await authoring.mutate('append', body);
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.requestId, requestId);
  assert.equal((await authoring.mutate('receipt', { requestId })).state, 'committed');
  assert.deepEqual(calls.map(call => call.name), ['get_page', 'get_page', 'append_page', 'get_write_request']);
  assert.ok(calls.slice(0, 2).every(call => call.args.body === 'none'));
  assert.deepEqual(calls[2].args, {
    slug, source_id: sourceId, request_id: requestId, text: body.content, expected_tail_sha256: tailHash,
    expected_revision: revision, refuse_lowering: true, wait_ms: 5000,
  });
});
