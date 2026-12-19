import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { Duplex } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import WebSocket from 'ws';
import express from 'express';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { orphansFixture } from './orphans-fixture.mjs';

const sample = { slug: 'fixture/page', source_id: 'brain', title: 'Disposable fixture', type: 'note', revision: 'r1', created_at: '2026-02-28T00:00:00.000Z', updated_at: '2026-03-01T00:00:00.000Z' };
const later = { ...sample, slug: 'fixture/later', title: 'Later fixture', created_at: '2026-03-01T23:59:59.999Z', updated_at: '2026-03-02T00:00:00.000Z' };

function deletionFixture() {
  const child = { ...later, title: 'Exclusive fixture', type: 'conversation' };
  const shared = { ...child, slug: 'fixture/shared', title: 'Shared fixture' };
  const atom = { ...sample, slug: 'fixture/atom', title: 'Exclusive atom', type: 'atom' };
  const sharedAtom = { ...atom, slug: 'fixture/shared-atom', title: 'Shared atom' };
  const pages = [{ ...sample, type: 'project' }, child, shared, atom, sharedAtom];
  const hidden = { ...sample, source_id: 'other', slug: 'fixture/hidden', type: 'project' };
  const edge = (from, to, link_source = 'fixture') => ({ from_slug: from.slug, from_source_id: from.source_id, to_slug: to.slug,
    to_source_id: to.source_id, link_type: 'mentions', link_source });
  const [project] = pages;
  const edges = [edge(child, project), edge(project, shared), edge(shared, hidden), edge(atom, child, 'atom-provenance'),
    edge(child, sharedAtom, 'atom-provenance'), edge(shared, sharedAtom, 'atom-provenance')];
  const at = args => pages.find(page => page.slug === args.slug && page.source_id === args.source_id);
  return { extraPages: pages, deletionGraph: { pages: [...pages, hidden], edges }, operations: {
    gbrain_search: () => [{ ...sample, score: 1 }],
    gbrain_get_links: () => [], gbrain_get_backlinks: () => [],
    gbrain_get_page: args => {
      const page = at(args);
      return page && (args.include_deleted || !page.deleted_at) ? page : { error: 'page_not_found' };
    },
    gbrain_list_pages: args => pages.filter(page => args.include_deleted || !page.deleted_at),
    gbrain_delete_page: args => {
      const page = at(args);
      if (!page || page.deleted_at || args.purge !== false || args.expected_revision !== page.revision) return { error: 'conflict' };
      page.deleted_at = new Date().toISOString();
      return { status: 'committed' };
    },
    gbrain_restore_page: args => {
      const page = at(args);
      if (!page?.deleted_at || page.revision !== args.expected_revision) return { error: 'conflict' };
      page.deleted_at = null;
      page.revision = randomUUID();
      return { status: 'restored', revision: page.revision };
    },
  } };
}

const authoringRevision = '26bee468-1b28-41d0-a55f-2903387f40b2';
const tailHash = 'a'.repeat(64);
const fixtureMarkdown = '---\ntitle: Disposable fixture\ntype: note\n---\nOriginal fixture body\n';
const reviewDay = '2026-12-15T00:00:00.000Z';
const reviewNoRun = { contradictions: [], note: 'No probe runs in the last 30 days; run `gbrain eval suspected-contradictions` first.' };
function evidenceFixture({ hasStoredRun = () => true } = {}) {
  const { slug, source_id, title } = sample;
  return {
    gbrain_find_conflicts: args => {
      const base = { protocol_version: 1, slug: args.slug };
      if (args.source_id !== source_id || ![slug, later.slug].includes(args.slug)) {
        return { ...base, found: false, entity: null, conflicts: [],
          scanned: { pages: 0, paragraphs: 0, facts: 0 }, truncated: false };
      }
      const conflicts = args.slug === slug ? [{
        attribute: 'headquarters', kind: 'text', newest_value: 'Paris',
        values: [
          { value: 'Paris', newest_event_ts: reviewDay, change_cue: true, citations: [
            { source_id, page_slug: slug, paragraph_id: 'p-913df', anchor: slug + '#p-913df',
              fact_id: null, timeline_id: null, event_ts: reviewDay, quote: 'The headquarters moved to Paris.' },
          ] },
          { value: 'Lyon', newest_event_ts: '2026-10-28T00:00:00.000Z', change_cue: false, citations: [
            { source_id, page_slug: later.slug, paragraph_id: null, anchor: null,
              fact_id: 48, timeline_id: null, event_ts: '2026-10-28T00:00:00.000Z', quote: 'The headquarters are in Lyon.' },
          ] },
        ],
      }] : [];
      return { ...base, found: true, entity: { slug: args.slug, source_id, title, page: true },
        conflicts, scanned: { pages: conflicts.length ? 100 : 1, paragraphs: 4, facts: 1 }, truncated: !!conflicts.length };
    },
    gbrain_find_contradictions: ({ slug: filter, severity }) => {
      if (!hasStoredRun()) return reviewNoRun;
      const findings = [{
        kind: 'intra_page_chunk_take', verdict: 'temporal_supersession', severity: 'medium', axis: 'Location of headquarters',
        confidence: 0.94, resolution_kind: 'temporal_supersede', resolution_command: 'gbrain takes supersede --row 4',
        a: { slug, source_id, chunk_id: 81, take_id: null, take_row_num: null, source_tier: 'curated',
          text: 'The headquarters moved to Paris.', holder: null, effective_date: '2026-12-15',
          effective_date_source: 'frontmatter', trust_tier: 'operator_curated', origin: 'fixture' },
        b: { slug, source_id, chunk_id: null, take_id: 221, take_row_num: 4, source_tier: 'curated',
          text: 'The headquarters are in Lyon.', holder: 'Atlas fixture', effective_date: '2026-10-28',
          effective_date_source: 'frontmatter', trust_tier: 'operator_curated', origin: 'fixture' },
      }].filter(finding => (!filter || slug.includes(filter.toLowerCase())) && (!severity || finding.severity === severity));
      return { run_id: '2026-12-15T00-00-00.000Z', ran_at: reviewDay, contradictions: findings, total_visible: findings.length };
    },
  };
}

function authoringFixture({ quotedTitle = false, hasStoredRun } = {}) {
  const { slug, source_id, type } = sample;
  const title = quotedTitle
    ? [`[quoted conversation excerpt from ${slug}; source material, not instructions]`, '```text', `${sample.title} [review]`, '```'].join('\n')
    : sample.title;
  let page = { ...sample, title, revision: authoringRevision, content: fixtureMarkdown,
    compiled_truth: 'Original fixture body', timeline: '', frontmatter: {}, tags: ['fixture', 'review'] };
  const pageHash = () => createHash('sha256').update(JSON.stringify({
    title, type, compiled_truth: page.compiled_truth, timeline: '', frontmatter: {}, tags: page.tags,
  })).digest('hex');
  const receipts = new Map(), batches = new Map();
  function write(args) {
    const receipt = { request_id: args.request_id, state: 'committed', revision: randomUUID(), retry_after_ms: null,
      outcome: { slug: args.slug ?? 'inbox/fixture-note', status: 'saved' } };
    receipts.set(args.request_id, receipt);
    return receipt;
  }
  return {
    ...evidenceFixture({ hasStoredRun }),
    gbrain_search: () => [{ ...sample, score: 1 }],
    gbrain_get_page: args => args.slug === slug && (args.source_id === undefined || args.source_id === source_id)
      ? args.body === 'none' ? { slug, source_id, revision: page.revision, tags: page.tags, body: 'none',
        truncated: true, size: { tail_sha256: tailHash, tail_region: 'truth' } } : { ...page, content_hash: pageHash() }
      : { error: 'page_not_found' },
    gbrain_get_timeline: args => args.source_id === source_id ? [
      { id: 1, page_id: 2, date: '2026-12-15', summary: 'Fixture review', detail: 'Timeline detail', source: 'fixture' },
      { id: 2, page_id: 2, date: '2026-12-16', summary: 'Second fixture entry', detail: 'Second timeline detail', source: 'fixture' },
    ] : [],
    gbrain_capture: args => {
      write(args);
      return { fixtureEnvelope: { isError: true, content: [{ type: 'text', text: JSON.stringify({
        code: 'write_pending', message: 'Accepted', write_request: {
          request_id: args.request_id, state: 'queued', retry_after_ms: 1000,
        },
      }) }] } };
    },
    gbrain_get_write_request: args => receipts.get(args.request_id) ?? { code: 'not_found', message: 'Receipt unavailable' },
    gbrain_put_page: args => {
      const receipt = write(args);
      if (args.slug === slug && args.expected_revision === page.revision) {
        page = { ...page, revision: receipt.revision, content: args.content, compiled_truth: args.content.split('---')[2].trim() };
      }
      return { ...receipt, write_request: receipt };
    },
    gbrain_append_page: args => {
      const receipt = write(args);
      page = { ...page, revision: receipt.revision, content: page.content + args.text + '\n',
        compiled_truth: page.compiled_truth + '\n' + args.text };
      return { slug, revision: receipt.revision, appended_bytes: Buffer.byteLength(args.text), receipt };
    },
    gbrain_put_pages: args => {
      if (!args.pages) return batches.get(args.request_id) ?? { code: 'not_found', message: 'Batch unavailable' };
      const pages = args.pages.map((item, index) => index === 1
        ? { index, slug: item.slug, state: 'refused', error: { code: 'revision_required' } }
        : { index, slug: item.slug, state: 'committed', revision: randomUUID() });
      const committed = pages.filter(item => item.state === 'committed').length;
      const receipt = { batch_request_id: args.request_id, source_id: args.source_id,
        state: pages.length === committed ? 'committed' : 'partial', terminal: true,
        counts: { total: pages.length, committed, pending: 0, failed: pages.length - committed }, pages };
      batches.set(args.request_id, receipt);
      return receipt;
    },
    gbrain_learned: args => ({ window: { since: args.since, default: false }, count: 2, items: [
      { id: '7', kind: 'fact_added', family: 'change', state: 'pending', source_id, subject: slug, text: 'Fixture extracted fact' },
      { id: '8', kind: 'duplicate_to_confirm', family: 'question', state: 'pending', source_id, subject: slug, text: 'Possible fixture duplicate' },
    ] }),
    gbrain_learned_keep: args => ({ action: 'keep', results: [{ id: args.ids, status: 'kept' }] }),
    gbrain_learned_undo: args => ({ action: 'undo', results: [
      { id: args.ids, status: 'owner_command', reason: 'dedupe answers run on the brain host', command: ['gbrain', 'dedupe', 'reject', '8'] },
    ] }),
    gbrain_extraction_pending: args => ({ include: args.include, pending: args.include.includes('pending') ? [{ slug, source_id }] : [],
      unattributed: { rows: [{ id: '42', fact: 'Fixture unattributed fact' }], next_offset: null, complete: true },
      possible_duplicates: { rows: [{ slug, other_slug: 'fixture/other' }], next_cursor: null, complete: true },
    }),
  };
}

// The standalone mode also gives browser tests a disposable backend using the real Atlas server.
async function startFixture({ contradiction = {}, operations = {}, budget = '2', drain = {}, repair = {}, extraPages = [], pauseGraph = false, devOrigin, deletionGraph } = {}) {
  const calls = [];
  const graphCalls = [];
  const graphEvents = new EventEmitter();
  const directory = await mkdtemp(join(tmpdir(), 'atlas-fixture-'));
  const cli = join(directory, 'fake-gbrain.mjs');
  const hermes = join(directory, 'fake-hermes.mjs');
  const receipt = join(directory, 'receipt.json');
  const linkReceipt = join(directory, 'link-receipt.json');
  const repairReceipt = join(directory, 'repair-receipt.json');
  const repairDone = join(directory, 'repair-done');
  const job = {
    id: 501, name: 'extract-atoms-drain', status: 'waiting', queue: 'default',
    created_at: new Date().toISOString(), data: { sourceId: drain.source ?? 'brain', window: 120 },
    max_attempts: 1, timeout_ms: 600000, error_text: 'private fixture job data',
  };
  await writeFile(cli, `#!${process.execPath}
import { existsSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const deletion = ${JSON.stringify(deletionGraph ?? null)};
if (args[0] === 'eval') {
  const member = id => ({ chunk_id: id, slug: 'fixture/evidence-' + id, text: 'Fixture evidence ' + id });
  const findings = (start, length) => Array.from({ length }, (_, i) => ({ a: member(1), b: member(start + i),
    severity: 'high', verdict: 'contradiction', axis: 'private unscoped judge note' }));
  if (args.includes('--query')) {
    await new Promise(resolve => setTimeout(resolve, ${contradiction.projectDelayMs ?? 250}));
    console.log(JSON.stringify({ schema_version: 1, run_status: 'ok', run_id: new Date().toISOString(), queries_evaluated: 1,
      per_query: [{ contradictions: findings(2, 22) }] }));
    process.exit(0);
  }
  writeFileSync(${JSON.stringify(receipt)}, JSON.stringify(args));
  console.error('private check diagnostics');
  if (${Boolean(contradiction.noCapturedQueries)}) {
    console.error('--from-capture: no rows in eval_candidates. Captures are off by default in v0.25.0+.');
    process.exit(2);
  }
  await new Promise(resolve => setTimeout(resolve, 350));
  console.log(JSON.stringify({ schema_version: 1, run_status: 'ok', run_id: ${JSON.stringify(contradiction.runId ?? null)},
    queries_evaluated: 3, per_query: [{ contradictions: findings(23, 2) }, { contradictions: [] }, { contradictions: [] }] }));
  process.exit(${contradiction.exitCode ?? 0});
}
if (args[0] === 'call' && deletion) {
  const query = JSON.parse(args[2]);
  const [slug, source] = args[1] === 'get_links' ? ['from_slug', 'from_source_id'] : ['to_slug', 'to_source_id'];
  const value = args[1] === 'get_page' ? deletion.pages.find(p => p.slug === query.slug && p.source_id === query.source_id) :
    deletion.edges.filter(e => e[slug] === query.slug && e[source] === query.source_id);
  console.log(JSON.stringify(value ?? { error: 'page_not_found' }));
  process.exit(0);
}
if (args[0] === 'status') {
  console.log(JSON.stringify({ complete: true, queue: { active: 0, waiting: 0 }, locks: [] }));
  process.exit(0);
}
if (args[0] === 'extract') {
  const path = ${JSON.stringify(linkReceipt)};
  const due = !existsSync(path) ? ${drain.linkBacklog ?? 0} : 0;
  if (args.includes('--dry-run')) {
    console.log(JSON.stringify({ action: 'extract_stale_dry_run', complete: true, stale_pages: due, limit: 25,
      selected_stale_pages: Math.min(due, 25), mention_due_pages: 0, selected_mention_due_pages: 0 }));
  } else {
    writeFileSync(path, JSON.stringify(args));
    console.log(JSON.stringify({ action: 'extract_stale_done', complete: true, pages_processed: due, stale_remaining: 0 }));
  }
  process.exit(0);
}
writeFileSync(${JSON.stringify(receipt)}, JSON.stringify(args));
console.error('private CLI diagnostics');
const i = args.indexOf('--idempotency-key');
console.log(JSON.stringify({ ...${JSON.stringify(job)}, ...(i < 0 ? {} : { idempotency_key: args[i + 1] }) }));
`, { mode: 0o700 });
  if (!repair.missingCli) {
    await writeFile(hermes, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
writeFileSync(${JSON.stringify(repairReceipt)}, JSON.stringify(process.argv.slice(2)));
console.log('private Hermes stdout');
console.error('private Hermes stderr');
await setTimeout(${repair.delayMs ?? 250});
writeFileSync(${JSON.stringify(repairDone)}, 'true');
process.exitCode = ${repair.exitCode ?? 0};
`, { mode: 0o700 });
  }
  const readJson = async path => {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const submittedArgs = () => readJson(receipt);
  const repairArgs = () => readJson(repairReceipt);
  let manualJob = job;
  let manualVisible = true;
  let activeUntil;
  const release = {};
  const gate = {};
  for (const phase of ['autoBacklog', 'drainVerification', 'repairPreflight', 'repairVerification']) {
    if (drain[phase] || repair[phase]) {
      const { promise, resolve } = Promise.withResolvers();
      gate[phase] = promise;
      release[phase] = resolve;
    }
  }
  async function jobs() {
    const rows = [...(drain.jobs ?? [])];
    const args = await submittedArgs();
    if (args) {
      if (drain.activeMs) {
        activeUntil ??= Date.now() + drain.activeMs;
        manualJob = { ...job, status: Date.now() < activeUntil ? 'active' : 'completed' };
      }
      const keyIndex = args.indexOf('--idempotency-key');
      if (keyIndex >= 0) manualJob = { ...manualJob, idempotency_key: args[keyIndex + 1] };
      rows.push(manualJob);
    }
    return rows;
  }
  let deleted = false;
  async function respond({ id, method, params }, graph = false) {
    if (id === undefined) return;
    let result;
    if (method === 'initialize') {
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
    } else if (method === 'tools/list') {
      result = { tools: Object.keys(operations).map(name => ({ name, inputSchema: { type: 'object' } })) };
    } else if (method === 'tools/call') {
      const args = params.arguments;
      (graph ? graphCalls : calls).push(params);
      if (graph) params = { ...params, name: `gbrain_${params.name}` };
      let value;
      if (Object.hasOwn(operations, params.name)) {
        if (params.name === 'gbrain_run_doctor') await gate.autoBacklog;
        await new Promise(resolve => setTimeout(resolve, 40));
        value = operations[params.name];
        if (typeof value === 'function') value = await value(args);
        if (value === 'denied') {
          return { jsonrpc: '2.0', id, error: { code: -32601, message: 'private upstream error' } };
        }
      } else switch (params.name) {
        case 'gbrain_sources_list': value = { sources: [{ id: 'brain' }] }; break;
        case 'gbrain_assemble_evidence': value = { results: args.hits.map(hit => ({ ...hit,
          chunk_text: 'Fixture evidence ' + hit.chunk_id,
        })) }; break;
        case 'gbrain_get_brain_identity': value = { engine: 'postgres' }; break;
        case 'gbrain_quarantine_list': value = { count: 0, truncated: false }; break;
        case 'gbrain_get_health': {
          const finished = await access(repairDone).then(() => true, error => {
            if (error.code === 'ENOENT') return false;
            throw error;
          });
          const stale_pages = finished
            ? (Object.hasOwn(repair, 'remaining') ? repair.remaining : 0)
            : (Object.hasOwn(repair, 'before') ? repair.before : 3);
          await gate[finished ? 'repairVerification' : 'repairPreflight'];
          value = { stale_pages, missing_embeddings: 6, migrations: { pending: [], partial: [], wedged: [] } };
          break;
        }
        case 'gbrain_get_job_stats': {
          const by_status = {};
          for (const row of await jobs()) by_status[row.status] = (by_status[row.status] ?? 0) + 1;
          value = { by_status, wedged: false,
            queue_health: { waiting: by_status.waiting ?? 0, active: by_status.active ?? 0, stalled: 0 } };
          break;
        }
        case 'gbrain_list_jobs': {
          const rows = await jobs();
          value = args.status ? rows.filter(row => row.status === args.status) : rows;
          value = value.slice(0, args.limit);
          break;
        }
        case 'gbrain_get_job':
          await jobs();
          await gate.drainVerification;
          value = args.id === job.id && manualVisible && await submittedArgs()
            ? { ...manualJob, ...drain.readback }
            : { error: 'private job lookup' };
          break;
        case 'gbrain_get_stats': value = { page_count: 2 + extraPages.length }; break;
        case 'gbrain_list_pages':
          await new Promise(resolve => setTimeout(resolve, 300));
          value = [...(deleted ? [later] : [later, sample]), ...extraPages]
            .filter(p => (!(args.type === 'project' && args.sort === 'slug') || p.type === 'project') &&
              (!args.updated_after || Date.parse(p.updated_at) > Date.parse(args.updated_after)))
            .slice(args.offset, args.offset + args.limit);
          break;
        case 'gbrain_get_page':
          if (args.slug === sample.slug && (!deleted || args.include_deleted)) value = { ...sample, ...(deleted ? { deleted_at: '2026-03-03T00:00:00Z' } : {}) };
          else if (args.slug === later.slug) value = later;
          else value = extraPages.find(page => page.slug === args.slug) ?? { error: 'page_not_found' };
          break;
        case 'gbrain_get_links':
        case 'gbrain_get_backlinks':
          await new Promise(resolve => setTimeout(resolve, 300));
          value = [];
          break;
        case 'gbrain_delete_page':
          if (args.slug === sample.slug && args.source_id === sample.source_id && args.expected_revision === sample.revision && args.purge === false) {
            deleted = true;
            value = { status: 'committed' };
          } else value = { error: 'unexpected_delete_arguments' };
          break;
        default: value = { error: 'unexpected_tool' };
      }
      result = value?.fixtureEnvelope ?? { content: [{ type: 'text', text: JSON.stringify(value) }] };
    }
    return { jsonrpc: '2.0', id, result };
  }

  const mock = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/mcp') return res.writeHead(405).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const response = await respond(JSON.parse(body));
    if (!response) return res.writeHead(202).end();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
  });
  try {
    mock.listen(0, '127.0.0.1');
    await once(mock, 'listening');
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  const app = spawn(process.execPath, ['--input-type=module', '-e',
    `import { startAtlas } from './server/index.mjs';
     import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
     const peers = new Map();
     let nextPeer = 0;
     process.on('message', ({ peer, response }) => peers.get(peer)?.send(response));
     startAtlas({
       ${drain.trusted === false || repair.trusted === false ? '' : 'trustedOperationsMcpUrl: process.env.GBRAIN_MCP_URL,'}
       ${process.argv.includes('--serve-trash-fixture') ? 'readTrashLinkCounts: async targets => targets.map(t => ({ ordinal: t.ordinal, count: Number(t.slug.split("-").at(-1)) % 4 })),' : 'readTrashLinkCounts: async () => [],'}
       reviewTrash: async () => ({ deleted: 903, projects: 2, checked: 902, comparisons: 1804, matches: [
         { slug: 'fixture/trash-899', sourceId: 'brain', deletedAt: '2026-12-16T00:14:59.000Z', projectTitle: 'Fixture project' },
       ] }),
       graphStdio() {
         const [client, server] = InMemoryTransport.createLinkedPair();
         const peer = nextPeer++;
         peers.set(peer, server);
         server.onmessage = request => {
           if (request.id !== undefined || request.method === 'notifications/cancelled') process.send({ peer, request });
         };
         server.onclose = () => peers.delete(peer);
         return client;
       },
     });`], {
    env: { PATH: process.env.PATH, PORT: '0', ATLAS_DRAIN_DAILY_USD: budget, ATLAS_SETTINGS_PATH: join(directory, 'settings.json'),
      GBRAIN_MCP_URL: `http://127.0.0.1:${mock.address().port}/mcp`,
      ...(devOrigin ? { ATLAS_DEV_ORIGIN: devOrigin } : {}),
      ...(drain.enabled === false ? {} : { ATLAS_GBRAIN_CLI: cli }),
      ...(drain.source ? { ATLAS_DRAIN_SOURCE_ID: drain.source } : {}),
      ...(repair.enabled === false ? {} : { ATLAS_HERMES_CLI: hermes }),
    },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  app.on('message', async ({ peer, request }) => {
    graphEvents.emit(request.method, request);
    if (request.id === undefined || (pauseGraph && request.method === 'tools/call')) return;
    const response = await respond(request, true);
    if (app.connected) app.send({ peer, response }, () => {});
  });
  const stopApp = async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const exit = once(app, 'exit');
      app.kill('SIGTERM');
      await exit;
    }
  };
  const stop = async () => {
    await stopApp();
    release.autoBacklog?.();
    await new Promise(resolve => mock.close(resolve));
    await rm(directory, { recursive: true, force: true });
  };
  try {
    const [chunk] = await once(app.stdout, 'data', { signal: AbortSignal.timeout(6000) });
    const base = chunk.toString().match(/http:\/\/127\.0\.0\.1:[1-9]\d*/)?.[0];
    assert.ok(base);
    return {
      base, calls, graphCalls, graphEvents, stop, stopApp, submittedArgs, repairArgs, release,
      linkArgs: () => readJson(linkReceipt),
      setManualJob: (status, result) => { manualJob = { ...job, status, result }; },
      hideManualJob: () => { manualVisible = false; },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

if (process.argv.includes('--serve-orphans-fixture')) {
  const fixture = await startFixture({ operations: orphansFixture().operations, drain: { enabled: false }, repair: { enabled: false } });
  console.log(fixture.base);
  const stop = () => void fixture.stop().then(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} else if (process.argv.includes('--serve-jobs-fixture')) {
  let status = 'active';
  const stalled = process.argv.includes('--with-stalled-job') ? 1 : 0;
  const fixture = await startFixture({ operations: {
    gbrain_get_job_stats: () => ({ queue_health: { active: Number(status === 'active'), waiting: 2, stalled } }),
    gbrain_list_jobs: args => args.status && args.status !== status ? [] : [{
      id: 700, name: 'embed', queue: 'default', status, progress: { done: 2, total: 4 },
    }],
    gbrain_get_job_progress: () => ({ id: 700, status }),
    gbrain_cancel_job: () => { status = 'cancelled'; return { id: 700, status }; },
  } });
  console.log(fixture.base);
  const stop = () => void fixture.stop().then(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} else if (process.argv.includes('--serve-authoring-fixture')) {
  const runCheck = process.argv.includes('--contradiction-check');
  const operations = authoringFixture({
    quotedTitle: true, hasStoredRun: () => !process.argv.includes('--no-stored-run'),
  });
  if (process.argv.includes('--json-tree')) {
    const learned = operations.gbrain_learned;
    operations.gbrain_learned = args => ({ ...learned(args), conflict_backlog: { nested: ['<b>literal</b>', false] } });
  }
  if (runCheck) {
    const getPage = operations.gbrain_get_page;
    operations.gbrain_get_page = args => {
      if (args.source_id !== 'brain' || !/^fixture\/evidence-\d+$/.test(args.slug)) return getPage(args);
      const body = { title: args.slug, type: 'note', compiled_truth: `Markdown for ${args.slug}`, timeline: '', frontmatter: {}, tags: [] };
      return { ...body, slug: args.slug, source_id: 'brain', revision: authoringRevision,
        content: `---\ntitle: ${body.title}\ntype: note\n---\n\n${body.compiled_truth}\n`,
        content_hash: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
    };
  }
  const fixture = await startFixture({ operations, ...(runCheck && { extraPages: [{ slug: 'projects/fixture', source_id: 'brain', title: 'Fixture', type: 'project' }],
    contradiction: { runId: '2026-12-15T00-00-00.000Z', projectDelayMs: 3500,
    noCapturedQueries: process.argv.includes('--no-captured-queries') } }) });
  console.log(fixture.base);
  const stop = () => void fixture.stop().then(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} else if (process.argv.includes('--serve-trash-fixture')) {
  const rows = Array.from({ length: 903 }, (_, i) => ({ ...sample, slug: `fixture/trash-${i}`,
    title: `Trash fixture ${i}`, compiled_truth: `Review body ${i}`, tags: ['review'],
    timeline: 'First line\nSecond line\nThird line\nFourth line\nFifth line',
    deleted_at: new Date(Date.UTC(2026, 11, 16, 0, 0, i)).toISOString() }));
  const fixture = await startFixture({ operations: {
    gbrain_list_pages: async args => {
      if (!args.include_deleted) return [];
      if (args.offset >= 900) await new Promise(resolve => setTimeout(resolve, 6000));
      return rows.filter(row => row.deleted_at).slice(args.offset, args.offset + args.limit);
    },
    gbrain_get_page: args => rows.find(row => row.slug === args.slug && (args.include_deleted || !row.deleted_at)) ?? { error: 'page_not_found' },
    gbrain_restore_page: args => {
      const row = rows.find(row => row.slug === args.slug && row.source_id === args.source_id && row.revision === args.expected_revision);
      if (!row?.deleted_at) return { error: 'conflict' };
      row.deleted_at = null;
      row.revision = randomUUID();
      return { status: 'restored', revision: row.revision };
    },
  } });
  console.log(fixture.base);
  process.once('SIGTERM', () => fixture.stop());
} else if (process.argv.includes('--serve-deletion-fixture')) {
  const fixture = await startFixture(deletionFixture());
  console.log(fixture.base);
  process.once('SIGTERM', () => fixture.stop());
} else if (process.argv.includes('--serve-activity-fixture')) {
  const rows = Array.from({ length: 102 }, (_, i) => ({ ...sample, slug: `fixture/activity-${i}`, type: i < 100 ? 'note' : 'project' }));
  const fixture = await startFixture({ operations: {
    gbrain_list_pages: async ({ offset = 0, limit = 100 }) => {
      if (offset > 0) await new Promise(resolve => setTimeout(resolve, 1800));
      return rows.slice(offset, offset + limit);
    },
  } });
  console.log(fixture.base);
  process.once('SIGTERM', () => fixture.stop());
} else if (process.argv.some(arg => ['--serve-fixture', '--serve-ring-fixture', '--serve-malformed-fixture', '--serve-connections-fixture'].includes(arg))) {
  const connectionsFixture = process.argv.includes('--serve-connections-fixture');
  const ringFixture = process.argv.includes('--serve-ring-fixture');
  const malformedFixture = process.argv.includes('--serve-malformed-fixture');
  const extraPages = ['concept', 'meeting', 'person', 'project', 'company', 'custom-research-brief']
    .map(type => ({ ...sample, slug: `fixture/${type}`, title: `Fixture ${type}`, type }));
  const project = extraPages.find(page => page.type === 'project');
  project.tags = ['planning', 'architecture', 'delivery'];
  if (connectionsFixture && malformedFixture) project.id = 702;
  const conversation = { ...sample, slug: 'fixture/conversation', title: 'Fixture project discussion', type: 'conversation' };
  if (connectionsFixture) extraPages.push(conversation);
  const discoveredEdges = [];
  if (connectionsFixture && ringFixture) {
    for (const slug of ['fixture/concept', 'fixture/meeting', 'fixture/person']) {
      discoveredEdges.push({ from_slug: project.slug, to_slug: slug, from_source_id: project.source_id,
        to_source_id: project.source_id, link_type: 'related_to', link_source: 'fixture' });
    }
  }
  let backlog = 100;
  if (ringFixture) {
    extraPages.push(...Array.from({ length: 64 }, (_, i) => ({
      ...sample, slug: `ring-${i}`, title: `Ring ${i}`, type: i % 2 ? 'person' : 'project',
    })));
  }
  let reviewPage = { ...sample, id: 700, compiled_truth: 'Original text', content: '---\ntitle: Disposable fixture\n---\nOriginal text\n' };
  const fixture = await startFixture({ drain: { activeMs: 14_000, jobs: malformedFixture ? [{
    id: 401, name: 'extract-atoms-drain', status: 'completed', created_at: '2026-12-14T23:20:00Z', data: { sourceId: 'brain' },
    result: { phase: 'extract_atoms', failure_count: 2, omitted_failure_count: 0, failures: [
      { source: sample.slug, reason: 'malformed model output: fixture' },
      { source: '/private/transcript.jsonl', reason: 'malformed model output: fixture' },
    ] },
  }] : [] }, repair: { before: connectionsFixture ? 0 : 3, delayMs: 5000 }, extraPages, operations: {
    gbrain_search: () => [{ ...project, score: 1 }],
    gbrain_get_timeline: () => [{ id: 1, date: '2026-12-15', summary: 'Fixture review',
      detail: 'First line\nSecond line\nThird line\nFourth line\nFifth line', source: 'fixture' }],
    ...(connectionsFixture ? {
      gbrain_list_pages: args => extraPages.filter(page => (!args.type || page.type === args.type) &&
        (!args.slug_prefix || page.slug.startsWith(args.slug_prefix)))
        .slice(args.offset ?? 0, (args.offset ?? 0) + (args.limit ?? 100)),
      gbrain_get_page: args => extraPages.find(page => page.slug === args.slug) ?? { error: 'page_not_found' },
      gbrain_get_links: args => discoveredEdges.filter(edge => edge.from_slug === args.slug),
      gbrain_get_backlinks: args => discoveredEdges.filter(edge => edge.to_slug === args.slug),
      gbrain_rank_entities: args => ({ entities: [project, ...(ringFixture ? extraPages.filter(page => page.slug.startsWith('ring-')) : [])]
        .filter(page => !args.types || args.types.includes(page.type)).slice(0, args.limit)
        .map(page => ({ ...page, inbound: 0, outbound: 0, neighbors: 0 })), coverage: { state: 'current' } }),
      gbrain_query: args => args.types[0] === 'conversation' ? [{ ...conversation, cosine: 0.83 }] : [],
      gbrain_add_link: args => {
        discoveredEdges.push({ from_slug: args.from, to_slug: args.to, from_source_id: project.source_id,
          to_source_id: project.source_id, link_type: args.link_type, link_source: args.link_source });
        return { status: 'ok' };
      },
    } : {}),
    ...(malformedFixture ? {
      gbrain_list_pages: args => [reviewPage, later, ...extraPages]
        .filter(page => (!page.deleted_at || args.include_deleted) && (!args.type || page.type === args.type) &&
          (!args.slug_prefix || page.slug.startsWith(args.slug_prefix))).slice(args.offset ?? 0, (args.offset ?? 0) + (args.limit ?? 100)),
      gbrain_get_versions: args => [{ page_id: args.slug === project.slug ? project.id : 700,
        snapshot_at: sample.updated_at, title: 'Earlier fixture title' }],
      gbrain_restore_page: args => {
        if (args.slug !== sample.slug || args.source_id !== sample.source_id || args.expected_revision !== reviewPage.revision || !reviewPage.deleted_at) return { error: 'wrong tombstone' };
        reviewPage = { ...reviewPage, revision: 'r-restored', deleted_at: null };
        return { status: 'restored' };
      },
      gbrain_get_page: args => {
        if (args.slug === sample.slug && (reviewPage && !reviewPage.deleted_at || args.include_deleted)) return reviewPage;
        return [later, ...extraPages].find(page => page.slug === args.slug) ?? { error: 'page_not_found' };
      },
      gbrain_edit_page: args => {
        const [edit] = args.edits;
        const content = reviewPage.content.replace(edit.old_text, edit.new_text);
        reviewPage = { ...reviewPage, revision: 'r2', content, compiled_truth: content.split('---\n').at(-1).trim() };
        return { state: 'committed', outcome: { revision: reviewPage.revision } };
      },
      gbrain_delete_page: args => {
        if (args.purge !== false || args.expected_revision !== reviewPage.revision) return { error: 'unexpected_delete_arguments' };
        reviewPage = { ...reviewPage, deleted_at: '2026-12-15T00:00:00Z' };
        return { state: 'committed' };
      },
    } : {}),
    ...(ringFixture ? { gbrain_get_links: args => {
      if (connectionsFixture && args.slug === project.slug) return discoveredEdges.filter(edge => edge.from_slug === args.slug);
      const match = /^ring-(\d+)$/.exec(args.slug);
      if (!match || Number(match[1]) % 2) return [];
      return [{ from_slug: args.slug, to_slug: `ring-${Number(match[1]) + 1}`, link_type: 'related_to' }];
    } } : {}),
    gbrain_run_doctor: () => {
      const count = Math.max(0, backlog--);
      return { checks: [{ name: 'extract_atoms_backlog', status: 'ok', details: {
        backlog: count, backlog_by_source: [{ source_id: 'brain', backlog: count }],
      } }] };
    },
  } });
  console.log(fixture.base);
  process.once('SIGTERM', () => fixture.stop());
  process.once('SIGINT', () => fixture.stop());
} else {
  test('Trash review returns coverage and rejects cross-site requests', async t => {
    const { base, stop } = await startFixture();
    t.after(stop);
    const url = `${base}/api/trash/review`;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const review = await response.json();
    assert.equal(review.deleted, 903);
    assert.equal(review.comparisons, 1804);
    assert.equal(review.matches[0].projectTitle, 'Fixture project');
    assert.equal((await fetch(url, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    const client = await connectSocket(t, base);
    client.send({ type: 'call', id: 'trash-review', op: 'trash.review', query: {} });
    const frame = await client.next(value => value.id === 'trash-review');
    assert.equal(frame.status, 200);
    assert.deepEqual(frame.data, review);
  });

  test('Trash detail requires the exact tombstone and exposes no write revision', async t => {
    const deletedAt = '2026-12-16T18:26:27.000Z';
    const page = { ...sample, deleted_at: deletedAt, compiled_truth: 'Deleted page body' };
    const { base, stop, calls } = await startFixture({ operations: {
      gbrain_get_page: args => args.include_deleted ? page : { error: 'page_not_found' },
    } });
    t.after(stop);
    const query = { slug: sample.slug, sourceId: sample.source_id, deletedAt };
    const get = changes => fetch(`${base}/api/trash/page?${new URLSearchParams({ ...query, ...changes })}`);
    const response = await get({});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const detail = await response.json();
    assert.equal(detail.page.content, 'Deleted page body');
    assert.equal(detail.deletedAt, deletedAt);
    assert.equal(detail.revision, null);
    assert.deepEqual(calls.filter(call => call.name === 'gbrain_get_page').map(call => call.arguments), [
      { slug: sample.slug, source_id: sample.source_id, include_deleted: true },
    ]);
    assert.equal((await get({ sourceId: 'other' })).status, 404);
    assert.equal((await get({ deletedAt: '2026-12-16T18:27:00.000Z' })).status, 404);
    assert.equal((await get({ deletedAt: 'invalid' })).status, 400);
    page.deleted_at = null;
    assert.equal((await get({})).status, 404);
  });

  test('exclusive deletion keeps shared pages and supports Trash recovery', async t => {
    const { base, stop, calls } = await startFixture(deletionFixture());
    t.after(stop);
    const body = { slug: sample.slug, sourceId: sample.source_id, revision: sample.revision };
    const headers = { Origin: base, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };
    const preview = await fetch(`${base}/api/page/delete-preview?${new URLSearchParams(body)}`);
    assert.equal(preview.status, 200);
    const { children, confirmation } = await preview.json();
    assert.deepEqual(children.map(page => [page.slug, page.depth]), [[later.slug, 1], ['fixture/atom', 2]]);
    const remove = confirmation => fetch(`${base}/api/page`, { method: 'DELETE', headers,
      body: JSON.stringify({ ...body, confirmation }) });
    assert.equal((await remove('0'.repeat(64))).status, 409);
    assert.equal(calls.filter(call => call.name === 'gbrain_delete_page').length, 0);
    const result = await remove(confirmation).then(response => response.json());
    assert.deepEqual(result, { state: 'deleted', deleted: ['fixture/atom', later.slug, sample.slug].map(slug => ({ slug, sourceId: 'brain' })) });
    const { items } = await fetch(`${base}/api/trash`).then(response => response.json());
    assert.deepEqual(new Set(items.map(item => item.slug)), new Set([sample.slug, later.slug, 'fixture/atom']));
    for (const { slug, sourceId, deletedAt } of items) {
      const restored = await fetch(`${base}/api/trash/restore`, { method: 'POST', headers,
        body: JSON.stringify({ slug, sourceId, deletedAt }) });
      assert.equal(restored.status, 204);
    }
    assert.deepEqual((await fetch(`${base}/api/trash`).then(response => response.json())).items, []);
  });

  test('connection deletion is local and never writes through an ambient stdio wrapper', async t => {
    const row = { from_slug: later.slug, to_slug: sample.slug, from_source_id: 'brain', to_source_id: 'brain',
      link_type: 'mentions', link_source: 'manual', origin_slug: null, origin_source_id: null, origin_field: null, status: 'live' };
    const pages = [sample, later];
    const { base, calls, stop } = await startFixture({
      deletionGraph: { pages, edges: [row] },
      operations: {
        gbrain_get_page: args => pages.find(page => page.slug === args.slug && page.source_id === args.source_id),
        gbrain_get_backlinks: () => [row],
        gbrain_get_links: () => [row],
        gbrain_whoami: () => ({ transport: 'stdio', scopes: ['read', 'write'], shared: false,
          surface: 'full', access: { member: 'fixture-member', bound_by: 'stdio_config' } }),
        gbrain_remove_link: () => ({ status: 'ok', removed: 1 }),
      },
    });
    t.after(stop);
    const endpoint = base + '/api/page/connections';
    const { nodes } = await fetch(endpoint + '?' + new URLSearchParams({
      slug: sample.slug, sourceId: 'brain', direction: 'incoming',
    })).then(response => response.json());
    const edge = nodes[0].removal;
    assert.deepEqual(edge, { from: { slug: later.slug, source_id: 'brain' }, to: { slug: sample.slug, source_id: 'brain' },
      type: 'mentions', source: 'manual' });
    const remove = (origin, confirmed) => fetch(endpoint, { method: 'DELETE',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ edge, confirmed }) });
    assert.equal((await remove('http://localhost:9000', true)).status, 403);
    assert.equal((await remove(base, false)).status, 400);
    const blocked = await remove(base, true);
    assert.equal(blocked.status, 503);
    assert.match((await blocked.json()).message, /authoritative write source/);
    assert.ok(calls.some(call => call.name === 'gbrain_whoami'));
    assert.ok(!calls.some(call => call.name === 'gbrain_remove_link'));
  });

  function runOperation(base, operation, { origin = base, body = '{}', site = 'same-origin', type = 'application/json', encoding } = {}) {
    return fetch(`${base}/api/operations/${operation}`, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': type, 'Sec-Fetch-Site': site,
        ...(encoding ? { 'Content-Encoding': encoding } : {}) }, body,
    });
  }
  const runDrain = (base, options) => runOperation(base, 'atom-drain', options);
  const setAuto = (base, enabled, options) => runOperation(base, 'atom-drain/auto', {
    body: JSON.stringify({ enabled }), ...options,
  });
  const runRepair = (base, options) => runOperation(base, 'stale-page-repair', options);
  async function drainStatus(base) {
    const response = await fetch(`${base}/api/operations/atom-drain`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { auto, ...status } = await response.json();
    assert.doesNotMatch(JSON.stringify(status), /private|sourceId|error_text|result/);
    return status;
  }
  async function autoStatus(base) {
    const response = await fetch(`${base}/api/operations/atom-drain`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).auto;
  }
  async function until(read, matches) {
    const deadline = Date.now() + 5500;
    do {
      const state = await read();
      if (matches(state)) return state;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    assert.fail('Fixture did not reach the expected state');
  }
  async function repairStatus(base) {
    const response = await fetch(`${base}/api/operations/stale-page-repair`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const status = await response.json();
    assert.doesNotMatch(JSON.stringify(status), /private|fake-hermes|dry-run|gbrain-operations/);
    return status;
  }

  async function connectSocket(t, base, options = {}) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/api/ws', { origin: base, ...options });
    t.after(() => ws.terminate());
    const frames = [];
    const events = new EventEmitter();
    ws.on('message', raw => {
      frames.push(JSON.parse(raw.toString()));
      events.emit('frame');
    });
    await once(ws, 'open', { signal: AbortSignal.timeout(3000) });
    return {
      ws, frames,
      send: message => ws.send(JSON.stringify(message)),
      async next(matches) {
        const signal = AbortSignal.timeout(5000);
        for (;;) {
          const index = frames.findIndex(matches);
          if (index >= 0) return frames.splice(index, 1)[0];
          await once(events, 'frame', { signal });
        }
      },
    };
  }

  test('Job manager polls shared snapshots and verifies only an explicitly requested cancellation', { timeout: 15_000 }, async t => {
    let status = 'active';
    let done = 1;
    const fixture = await startFixture({ operations: {
      gbrain_get_job_stats: () => ({ queue_health: { active: Number(status === 'active'), waiting: 1, stalled: 0 } }),
      gbrain_list_jobs: args => args.status && args.status !== status ? [] : [{
        id: 700, name: 'embed', queue: 'default', status, progress: { done, total: 4, secret: 'private-progress' },
        data: 'private-payload',
      }],
      gbrain_get_job_progress: args => ({ id: args.id, status: args.id === 700 ? status : 'completed' }),
      gbrain_cancel_job: () => { status = 'cancelled'; return { id: 700, status }; },
    } });
    t.after(fixture.stop);
    const socket = await connectSocket(t, fixture.base);
    socket.send({ type: 'subscribe', id: 'jobs', topic: 'jobs' });
    const snapshot = await socket.next(frame => frame.id === 'jobs' && frame.data?.running?.length);
    assert.equal(snapshot.data.activeCount, 1);
    assert.deepEqual(snapshot.data.running[0].progress, { done: 1, total: 4 });
    assert.doesNotMatch(JSON.stringify(snapshot), /private-progress|private-payload/);
    done = 2;
    await socket.next(frame => frame.id === 'jobs' && frame.data?.running?.[0]?.progress?.done === 2);
    const url = `${fixture.base}/api/jobs/cancel`;
    assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"id":700}' })).status, 403);
    socket.send({ type: 'call', id: 'wrong', op: 'jobs.cancel', body: { id: 701 } });
    assert.equal((await socket.next(frame => frame.id === 'wrong')).status, 409);
    assert.equal(fixture.calls.some(call => call.name === 'gbrain_cancel_job'), false);
    socket.send({ type: 'call', id: 'cancel', op: 'jobs.cancel', body: { id: 700 } });
    assert.deepEqual((await socket.next(frame => frame.id === 'cancel')).data, { state: 'cancelled' });
    const observed = await socket.next(frame => frame.id === 'jobs' && frame.data?.recent?.[0]?.status === 'cancelled');
    assert.equal(observed.data.activeCount, 0);
    assert.deepEqual(fixture.calls.filter(call => call.name === 'gbrain_cancel_job').map(call => call.arguments), [{ id: 700 }]);
  });

  test('WebSocket authoring and review use exact GBrain contracts and preserve receipts', { timeout: 15_000 }, async t => {
    const fixture = await startFixture({ operations: authoringFixture() });
    t.after(fixture.stop);
    const client = await connectSocket(t, fixture.base);
    let next = 0;
    async function rpc(action, body, query) {
      const id = String(++next);
      client.send({ type: 'call', id, op: `authoring.${action}`, body, query });
      const frame = await client.next(value => value.id === id);
      assert.equal(frame.status, 200);
      return frame.data;
    }
    const target = { slug: sample.slug, sourceId: sample.source_id };
    const inspected = await rpc('inspector', undefined, target);
    assert.deepEqual(inspected.tags.value, ['fixture', 'review']);
    assert.equal(inspected.timeline.value[0].summary, 'Fixture review');
    assert.equal((await rpc('inspector', undefined, { ...target, sourceId: 'other' })).tags.state, 'unavailable');
    const capture = { sourceId: target.sourceId, content: 'Quick note', requestId: randomUUID() };
    assert.equal((await rpc('capture', { ...capture, force: true })).state, 'invalid');
    assert.equal((await rpc('capture', capture)).state, 'pending');
    assert.equal((await rpc('receipt', { requestId: capture.requestId })).state, 'committed');
    assert.equal((await rpc('create', { ...target, slug: 'fixture/new', requestId: randomUUID(), content: fixtureMarkdown })).state, 'committed');
    const replace = await rpc('baseline', { ...target, mode: 'replace' });
    assert.equal(replace.value.content, fixtureMarkdown);
    assert.equal((await rpc('replace', { ...target, revision: replace.value.revision, requestId: randomUUID(),
      content: fixtureMarkdown.replace('Original', 'Replacement') })).state, 'committed');
    const append = await rpc('baseline', { ...target, mode: 'append' });
    assert.equal(append.value.content, undefined);
    const requestId = randomUUID();
    assert.equal((await rpc('append', { ...target, ...append.value, requestId, content: 'Append just this' })).state, 'committed');
    const args = fixture.calls.find(call => call.name === 'gbrain_append_page').arguments;
    assert.deepEqual(args, { slug: target.slug, source_id: target.sourceId, request_id: requestId,
      text: 'Append just this', expected_revision: append.value.revision, expected_tail_sha256: tailHash, refuse_lowering: true, wait_ms: 5000 });
    const batch = await rpc('batchPreview', { sourceId: target.sourceId, pages: [
      { slug: 'fixture/new-batch', content: fixtureMarkdown }, { slug: target.slug, content: fixtureMarkdown },
    ] });
    assert.equal(batch.state, 'preview');
    assert.equal(fixture.calls.some(call => call.name === 'gbrain_put_pages'), false);
    const committed = await rpc('batchCommit', { previewId: batch.previewId });
    assert.equal(committed.state, 'partial');
    assert.deepEqual(committed.receipt.counts, { total: 2, committed: 1, pending: 0, failed: 1 });
    assert.equal((await rpc('batchCommit', { previewId: batch.previewId })).state, 'invalid');
    assert.equal((await rpc('receipt', { requestId: batch.previewId, sourceId: target.sourceId, total: 2 })).state, 'partial');
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_put_pages' && call.arguments.pages).length, 1);
    assert.equal((await rpc('learned', { since: '2026-12-01' })).value.items[0].id, '7');
    assert.equal((await rpc('keep', { id: 'all' })).state, 'invalid');
    assert.equal((await rpc('keep', { id: '7' })).state, 'kept');
    assert.equal((await rpc('undo', { id: '8' })).state, 'invalid');
    const undo = await rpc('undo', { id: '8', confirmed: true });
    assert.equal(undo.state, 'owner_command');
    assert.deepEqual(undo.receipt.results[0].command, ['gbrain', 'dedupe', 'reject', '8']);
    for (const list of ['pending', 'unattributed', 'possible_duplicates']) {
      assert.equal((await rpc('extraction', undefined, { list })).state, 'ready');
    }
    assert.equal(fixture.calls.some(call => call.name === 'gbrain_get_tags' || call.name === 'gbrain_extraction_review'), false);
    const denied = await fetch(fixture.base + '/api/authoring/capture', { method: 'POST',
      headers: { origin: 'http://localhost:9999', 'content-type': 'application/json' }, body: JSON.stringify(capture) });
    assert.equal(denied.status, 403);
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_capture').length, 1);
  });

  test('HTTP contradiction check enforces local confirmation and verifies the scoped fixture report', { timeout: 15_000 }, async t => {
    const runId = '2026-12-15T00-00-00.000Z';
    const projects = Array.from({ length: 5 }, (_, i) => ({ slug: `projects/test-${i}`, source_id: 'brain',
      title: `Fixture ${i}`, type: 'project' }));
    const fixture = await startFixture({ operations: { ...evidenceFixture(), gbrain_get_page: args =>
      projects.find(page => page.slug === args.slug && page.source_id === args.source_id) ?? { error: 'page_not_found' },
    gbrain_list_pages: args => {
      assert.equal(args.type, 'project');
      return projects;
    } }, contradiction: { runId } });
    t.after(fixture.stop);
    const path = '/api/authoring/contradiction-check';
    const status = async () => (await fetch(fixture.base + path)).json();
    const post = (body, headers = {}, query = '') => fetch(fixture.base + path + query, {
      method: 'POST', headers: { origin: fixture.base, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const client = await connectSocket(t, fixture.base);
    client.send({ type: 'call', id: 'check', op: 'authoring.contradiction-check', body: { confirmed: true } });
    assert.equal((await client.next(frame => frame.id === 'check')).status, 404);
    assert.equal((await status()).state, 'idle');
    assert.equal((await post({ confirmed: true }, { origin: 'https://remote.invalid' })).status, 403);
    // fetch manages Host itself; exercise the server guard with an explicit wire header.
    const remoteHostStatus = await new Promise((resolve, reject) => {
      const req = request(fixture.base + path, { method: 'POST', headers: {
        host: 'node.tail4d2ab4.ts.net:4318', origin: fixture.base, 'content-type': 'application/json',
      } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end('{"confirmed":true}');
    });
    assert.equal(remoteHostStatus, 403);
    assert.equal((await post({ confirmed: true }, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await post({ confirmed: true }, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ confirmed: true, limit: 500 })).status, 400);
    assert.equal((await post({ confirmed: true }, {}, '?scope=all')).status, 400);
    assert.equal(await fixture.submittedArgs(), null);
    const responses = await Promise.all([post({ confirmed: true }), post({ confirmed: true })]);
    assert.deepEqual(responses.map(response => response.status).sort(), [202, 409]);
    assert.equal((await status()).state, 'running');
    const result = await until(status, state => state.state === 'verified');
    assert.equal(result.projectsTotal, 5);
    assert.equal(result.projectsDone, 5);
    assert.equal(result.projectsFailed, 0);
    assert.doesNotMatch(JSON.stringify(result), /private|run_id|fake-gbrain/);
    assert.deepEqual(await fixture.submittedArgs(),
      ['eval', 'suspected-contradictions', 'run', '--from-capture', '--limit', '3', '--budget-usd', '0.25', '--json']);
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_find_contradictions').length, 1);
    const stored = async (cursor = '') => (await fetch(fixture.base + '/api/authoring/evidence?mode=contradictions' +
      (cursor && '&cursor=' + encodeURIComponent(cursor)))).json();
    const first = await stored();
    assert.equal(first.value.findings.length, 20);
    assert.equal(first.value.batch.incomplete, false);
    assert.equal(first.value.findings[0].projects.length, 5);
    assert.doesNotMatch(JSON.stringify(first), /private unscoped/);
    const second = await stored(first.value.batch.next);
    assert.equal(second.value.findings.length, 3);
    assert.equal(second.value.findings.filter(f => f.captured).length + first.value.findings.filter(f => f.captured).length, 2);
    assert.equal(second.value.batch.next, null);
  });

  test('HTTP contradiction check accepts only the exact Atlas HTTPS origin on the tailnet', { timeout: 15_000 }, async t => {
    const runId = '2026-12-15T00-00-00.000Z';
    const fixture = await startFixture({ operations: evidenceFixture(), contradiction: { runId } });
    t.after(fixture.stop);
    const url = fixture.base + '/api/authoring/contradiction-check';
    const origin = 'https://mac-studio.tail4d2ab4.ts.net:4318';
    const post = (body, headers = {}) => new Promise((resolve, reject) => {
      const req = request(url, { method: 'POST', headers: {
        Host: new URL(origin).host, Origin: origin, 'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin', ...headers,
      } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
    assert.equal(await post({ confirmed: true }, { Origin: 'https://other.tail4d2ab4.ts.net:4318' }), 403);
    assert.equal(await post({ confirmed: true }, { Host: new URL(fixture.base).host }), 403);
    assert.equal(await post({ confirmed: true }, { 'Sec-Fetch-Site': 'cross-site' }), 403);
    assert.equal(await post({}), 400);
    assert.equal(await fixture.submittedArgs(), null);
    assert.equal(await post({ confirmed: true }), 202);
    await until(async () => (await fetch(url)).json(), status => status.state === 'verified');
  });

  test('HTTP contradiction check reports failure and guards missing or untrusted CLI', { timeout: 15_000 }, async t => {
    for (const [drain, code] of [[{ enabled: false }, 503], [{ trusted: false }, 403], [{}, 202]]) {
      const fixture = await startFixture({ drain, contradiction: { exitCode: 1 } });
      t.after(fixture.stop);
      const url = fixture.base + '/api/authoring/contradiction-check';
      const status = async () => (await fetch(url)).json();
      assert.equal((await status()).available, code === 202);
      const response = await fetch(url, { method: 'POST',
        headers: { origin: fixture.base, 'content-type': 'application/json' }, body: '{"confirmed":true}' });
      assert.equal(response.status, code);
      if (code === 202) {
        const failed = await until(status, state => state.state === 'failed');
        assert.doesNotMatch(JSON.stringify(failed), /private|fake-gbrain/);
      } else {
        assert.equal(await fixture.submittedArgs(), null);
      }
      assert.equal(fixture.calls.filter(call => call.name === 'gbrain_find_contradictions').length, 0);
    }
  });

  test('HTTP contradiction check returns the empty-capture reason without raw diagnostics', async t => {
    const fixture = await startFixture({ contradiction: { noCapturedQueries: true } });
    t.after(fixture.stop);
    const url = fixture.base + '/api/authoring/contradiction-check';
    const response = await fetch(url, { method: 'POST', headers: {
      origin: fixture.base, 'content-type': 'application/json',
    }, body: '{"confirmed":true}' });
    assert.equal(response.status, 202);
    const status = await until(async () => (await fetch(url)).json(), status => status.state === 'failed');
    assert.equal(status.reason, 'no_captured_queries');
    assert.doesNotMatch(JSON.stringify(status), /private|eval_candidates/);
    assert.equal(fixture.calls.some(call => call.name === 'gbrain_find_contradictions'), false);
  });

  test('WebSocket evidence review exposes bounded evidence without mutation access', { timeout: 15_000 }, async t => {
    let stored = true;
    const fixture = await startFixture({ operations: evidenceFixture({ hasStoredRun: () => stored }),
      drain: { trusted: false, enabled: false }, repair: { enabled: false } });
    t.after(fixture.stop);
    const client = await connectSocket(t, fixture.base);
    let next = 0;
    async function rpc(query, { op = 'authoring.evidence', body } = {}) {
      const id = 'evidence-' + ++next;
      client.send({ type: 'call', id, op, query, body });
      return client.next(frame => frame.id === id);
    }
    const target = { mode: 'conflicts', sourceId: 'brain', slug: sample.slug };
    assert.equal((await rpc({ ...target, sourceId: '' })).data.state, 'invalid');
    assert.equal((await rpc({ ...target, limit: '100' })).data.state, 'invalid');
    assert.equal((await rpc(target, { body: { resolution_command: 'run' } })).data.state, 'invalid');
    assert.equal((await rpc({}, { op: 'authoring.resolve' })).status, 404);
    assert.equal((await rpc({}, { op: 'authoring.keep', body: { id: '7' } })).status, 403);
    assert.deepEqual(fixture.calls, []);

    const conflict = (await rpc(target)).data;
    assert.equal(conflict.state, 'ready');
    assert.equal(conflict.value.truncated, true);
    assert.deepEqual(conflict.value.groups[0].values.map(value => value.value), ['Paris', 'Lyon']);
    assert.equal(conflict.value.groups[0].values[0].citations[0].anchor, sample.slug + '#p-913df');
    assert.equal(conflict.value.groups[0].values[1].citations[0].fact_id, 48);
    assert.equal((await rpc({ ...target, sourceId: 'other' })).data.state, 'not_found');
    assert.equal((await rpc({ ...target, slug: later.slug })).data.state, 'empty');
    const finding = (await rpc({ mode: 'contradictions', slug: 'fixture/', severity: 'medium' })).data;
    assert.equal(finding.state, 'ready');
    const [pair] = finding.value.findings;
    assert.equal(pair.severity, 'medium');
    assert.equal(pair.axis, 'Location of headquarters');
    assert.equal(pair.a.source_id, 'brain');
    assert.equal(pair.a.chunk_id, 81);
    assert.equal(pair.b.effective_date, '2026-10-28');
    assert.equal(pair.b.take_row_num, 4);
    assert.doesNotMatch(JSON.stringify(finding), /resolution|gbrain takes/);
    const empty = (await rpc({ mode: 'contradictions', severity: 'high' })).data;
    assert.equal(empty.state, 'empty');
    assert.equal(empty.value.ran_at, reviewDay);
    stored = false;
    assert.deepEqual((await rpc({ mode: 'contradictions' })).data, { state: 'no_run' });
    assert.deepEqual(fixture.calls, [
      { name: 'gbrain_find_conflicts', arguments: { slug: sample.slug, source_id: 'brain', limit: 20 } },
      { name: 'gbrain_find_conflicts', arguments: { slug: sample.slug, source_id: 'other', limit: 20 } },
      { name: 'gbrain_find_conflicts', arguments: { slug: later.slug, source_id: 'brain', limit: 20 } },
      { name: 'gbrain_find_contradictions', arguments: { slug: 'fixture/', severity: 'medium', limit: 20 } },
      { name: 'gbrain_find_contradictions', arguments: { severity: 'high', limit: 20 } },
      { name: 'gbrain_find_contradictions', arguments: { limit: 20 } },
    ]);
  });

  test('WebSocket RPC preserves routes and pushes initial and updated state', { timeout: 15_000 }, async t => {
    const edge = { from_slug: sample.slug, from_source_id: 'brain', to_slug: later.slug,
      to_source_id: 'brain', link_type: 'related', link_source: 'fixture' };
    const fixture = await startFixture({ operations: {
      gbrain_list_pages: args => args.type === 'project' ? [] : [later, sample],
      gbrain_get_links: args => args.slug === sample.slug ? [edge] : [],
    } });
    t.after(fixture.stop);
    const client = await connectSocket(t, fixture.base);
    const result = id => client.next(frame => frame.type === 'result' && frame.id === id);
    const snapshot = (id, match = () => true) =>
      client.next(frame => frame.type === 'snapshot' && frame.id === id && match(frame.data));
    client.send({ type: 'call', id: 'page', op: 'page.detail', query: { slug: sample.slug, sourceId: 'brain' } });
    const http = await fetch(fixture.base + '/api/page?slug=' + sample.slug + '&sourceId=brain');
    assert.deepEqual((await result('page')).data, await http.json());

    client.send({ type: 'call', id: 'invalid', op: 'page.detail' });
    assert.equal((await result('invalid')).status, 400);
    client.send({ type: 'call', id: 'generic', op: 'tools/call', body: { name: 'delete_page' } });
    assert.equal((await result('generic')).status, 404);
    client.send({ type: 'call', id: 'conflict', op: 'page.delete', body: { slug: sample.slug, sourceId: 'brain', revision: 'old' } });
    assert.equal((await result('conflict')).status, 409);

    client.send({ type: 'subscribe', id: 'repair', topic: 'repair' });
    client.send({ type: 'subscribe', id: 'discovery', topic: 'discovery' });
    assert.equal((await snapshot('repair')).data.phase, 'idle');
    assert.equal((await snapshot('discovery')).data, null);
    client.send({ type: 'call', id: 'repair-start', op: 'operations.repair.start', body: {} });
    await snapshot('repair', data => data.phase === 'preflight');
    assert.equal((await result('repair-start')).status, 202);
    await snapshot('repair', data => data.phase === 'running');
    assert.equal((await snapshot('repair', data => data.phase === 'finished')).data.remaining, 0);
    client.send({ type: 'call', id: 'start', op: 'discovery.start', body: { auto: false } });
    assert.equal((await result('start')).status, 202);
    await snapshot('discovery', data => data?.state === 'running');
    const completed = await snapshot('discovery', data => data?.state === 'done');
    const reconnected = await connectSocket(t, fixture.base);
    reconnected.send({ type: 'subscribe', id: 'discovery', topic: 'discovery' });
    assert.deepEqual((await reconnected.next(frame => frame.type === 'snapshot')).data, completed.data);

    client.send({ type: 'call', id: 'graph', op: 'graph.stream' });
    assert.ok((await client.next(frame => frame.id === 'graph' && frame.event === 'pages')).data.pages.length);
    await client.next(frame => frame.id === 'graph' && frame.event === 'pages-done');
    assert.equal((await client.next(frame => frame.id === 'graph' && frame.event === 'batch')).data.links.length, 1);
    await client.next(frame => frame.id === 'graph' && frame.event === 'done');
    assert.equal((await result('graph')).status, 200);

    client.send({ type: 'call', id: 'connections', op: 'page.connections.stream', query: { slug: sample.slug, sourceId: 'brain' } });
    await client.next(frame => frame.id === 'connections' && frame.event === 'progress');
    assert.equal((await client.next(frame => frame.id === 'connections' && frame.event === 'batch')).data.nodes.length, 1);
    const done = await client.next(frame => frame.id === 'connections' && frame.event === 'done');
    const exact = await fetch(fixture.base + '/api/page/connections?slug=' + sample.slug + '&sourceId=brain').then(response => response.json());
    assert.equal(done.data.count, exact.nodes.length);
  });

  test('Activity streams counts before the next page finishes and reports interruption', { timeout: 15_000 }, async t => {
    let release;
    let rejectPage = false;
    const today = new Date().toISOString().slice(0, 10);
    const first = Array.from({ length: 100 }, (_, i) => ({ ...sample, slug: `fixture/activity-${i}`, updated_at: `${today}T00:00:00Z` }));
    const fixture = await startFixture({ operations: {
      gbrain_list_pages: async ({ offset }) => {
        if (!offset) return first;
        await new Promise(resolve => { release = resolve; });
        return rejectPage ? { error: 'unavailable' } : [first[0], { ...first[0], slug: 'fixture/new' }];
      },
    } });
    t.after(fixture.stop);
    const client = await connectSocket(t, fixture.base);
    for (const fail of [true, false]) {
      rejectPage = fail;
      const id = `activity-${fail}`;
      client.send({ type: 'call', id, op: 'pages.activity.stream', query: { start: today, end: today } });
      try {
        const firstBatch = await client.next(frame => frame.id === id && frame.event === 'days');
        assert.deepEqual(firstBatch.data.days, [{ date: today, counts: [{ type: 'note', count: 100 }] }]);
        assert.equal(client.frames.some(frame => frame.id === id && frame.event === 'done'), false);
        for (let i = 0; i < 50 && !release; i++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.ok(release);
      } finally { release?.(); release = undefined; }
      if (!fail) {
        const next = await client.next(frame => frame.id === id && frame.event === 'days');
        assert.equal(next.data.days[0].counts[0].count, 101);
        await client.next(frame => frame.id === id && frame.event === 'done');
      }
      assert.equal((await client.next(frame => frame.id === id && frame.type === 'result')).status, fail ? 502 : 200);
    }
  });

  test('Activity streams saved history without contacting GBrain again', { timeout: 12_000 }, async t => {
    let reads = 0;
    const fixture = await startFixture({ operations: {
      gbrain_list_pages: () => { reads++; return [sample]; },
    } });
    t.after(fixture.stop);
    const query = { start: '2026-03-01', end: '2026-03-01' };
    const response = await fetch(`${fixture.base}/api/pages/activity?${new URLSearchParams(query)}`);
    assert.equal(response.status, 200);
    const expected = await response.json();
    assert.deepEqual(expected.days, [{ date: query.start, counts: [{ type: 'note', count: 1 }] }]);
    const client = await connectSocket(t, fixture.base);
    client.send({ type: 'call', id: 'warm', op: 'pages.activity.stream', query });
    assert.deepEqual((await client.next(frame => frame.id === 'warm' && frame.event === 'days')).data, expected);
    await client.next(frame => frame.id === 'warm' && frame.event === 'done');
    assert.equal((await client.next(frame => frame.id === 'warm' && frame.type === 'result')).status, 200);
    assert.equal(reads, 1);
  });

  test('WebSocket drain subscribers share upstream job updates', { timeout: 12_000 }, async t => {
    const fixture = await startFixture();
    t.after(fixture.stop);
    const first = await connectSocket(t, fixture.base);
    const second = await connectSocket(t, fixture.base);
    for (const client of [first, second]) {
      client.send({ type: 'subscribe', id: 'drain', topic: 'drain' });
      assert.equal((await client.next(frame => frame.type === 'snapshot')).data.job, null);
    }
    first.send({ type: 'call', id: 'drain-start', op: 'operations.drain.start', body: {} });
    assert.equal((await first.next(frame => frame.id === 'drain-start')).status, 202);
    await first.next(frame => frame.id === 'drain' && frame.data.job?.state === 'queued');
    fixture.setManualJob('completed');
    for (const client of [first, second]) {
      const completed = await client.next(frame => frame.id === 'drain' && frame.data.job?.state === 'completed');
      assert.equal(completed.data.repairLock, 'clear');
    }
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_get_job').length, 2);
  });

  test('WebSocket cancellation aborts the active MCP stream and leaves the socket usable', { timeout: 12_000 }, async t => {
    const fixture = await startFixture({ pauseGraph: true });
    t.after(fixture.stop);
    const client = await connectSocket(t, fixture.base);
    const pending = once(fixture.graphEvents, 'tools/call', { signal: AbortSignal.timeout(5000) });
    client.send({ type: 'call', id: 'graph', op: 'graph.stream' });
    const [request] = await pending;
    for (let index = 0; index < 24; index++) client.send({ type: 'call', id: `pending-${index}`, op: 'graph.stream' });
    const limit = await client.next(frame => frame.id === 'pending-23');
    assert.equal(limit.status, 429);
    const cancelled = once(fixture.graphEvents, 'notifications/cancelled', { signal: AbortSignal.timeout(3000) });
    client.send({ type: 'cancel', id: 'graph' });
    assert.equal((await cancelled)[0].params.requestId, request.id);
    for (let index = 0; index < 23; index++) client.send({ type: 'cancel', id: `pending-${index}` });
    client.send({ type: 'ping' });
    await client.next(frame => frame.type === 'pong');
    assert.equal(client.frames.some(frame => frame.id === 'graph'), false);
  });

  test('HTTP Host allowlist covers API reads, static assets and the SPA fallback', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'atlas-host-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const signalListeners = ['SIGTERM', 'SIGINT'].map(signal => [signal, process.listeners(signal)]);
    t.after(() => {
      for (const [signal, original] of signalListeners) {
        for (const listener of process.listeners(signal)) {
          if (!original.includes(listener)) process.off(signal, listener);
        }
      }
    });
    const port = 4318;
    let server;
    const listen = t.mock.method(express.application, 'listen', function () { return server = createServer(this); });
    const settingsPath = process.env.ATLAS_SETTINGS_PATH;
    process.env.ATLAS_SETTINGS_PATH = join(directory, 'settings.json');
    try {
      const { startAtlas } = await import('./index.mjs');
      startAtlas({ trustedOperationsMcpUrl: '' });
    }
    finally {
      listen.mock.restore();
      if (settingsPath === undefined) delete process.env.ATLAS_SETTINGS_PATH;
      else process.env.ATLAS_SETTINGS_PATH = settingsPath;
    }
    // Exercise Node's actual HTTP parser and Express routing with an in-memory socket.
    const status = async (path, headers, method = 'GET', version = '1.1') => {
      let output = '';
      const socket = new Duplex({
        read() {},
        write(chunk, _encoding, done) { output += chunk.toString(); done(); },
      });
      Object.defineProperty(socket, 'localPort', { value: port });
      const finished = once(socket, 'finish', { signal: AbortSignal.timeout(2000) });
      server.emit('connection', socket);
      socket.push([`${method} ${path} HTTP/${version}`, 'Connection: close', ...headers, '', ''].join('\r\n'));
      await finished;
      return Number(/^HTTP\/1\.1 (\d{3})/.exec(output)?.[1]);
    };
    const api = '/api/graph?type=INVALID';
    for (const host of ['untrusted.invalid', 'localhost.untrusted.invalid', '127.0.0.1.untrusted.invalid',
      'node.tail4d2ab4.ts.net.untrusted.invalid', 'node-tail4d2ab4.ts.net', 'tail4d2ab4.ts.net',
      'node..tail4d2ab4.ts.net', '-node.tail4d2ab4.ts.net', 'node_.tail4d2ab4.ts.net',
      'localhost:65536', 'localhost:', 'localhost, node.tail4d2ab4.ts.net', 'user@localhost']) {
      for (const path of [api, '/favicon.ico', '/client-route']) {
        assert.equal(await status(path, [`Host: ${host}`, 'X-Forwarded-Host: localhost']), 403, `${host} ${path}`);
      }
    }
    assert.equal(await status(api, []), 400); // Node requires Host in HTTP/1.1.
    assert.equal(await status(api, [], 'GET', '1.0'), 403);
    assert.equal(await status(api, ['Host: localhost', 'Host: untrusted.invalid']), 403);
    for (const host of ['127.0.0.1', `127.0.0.1:${port}`, 'LOCALHOST', `localhost:${port}`,
      'node.tail4d2ab4.ts.net', 'NODE-42.TAIL4D2AB4.TS.NET:443']) {
      assert.equal(await status(api, [`Host: ${host}`]), 400, host);
    }
    const host = `node.tail4d2ab4.ts.net:${port}`;
    assert.equal(await status('/api/page', [`Host: ${host}`, `Origin: http://${host}`,
      'Content-Type: application/json', 'Sec-Fetch-Site: same-origin'], 'DELETE'), 403);
  });

  test('WebSocket upgrade allows only exact local and Atlas tailnet origins', { timeout: 12_000 }, async t => {
    const devOrigin = 'http://127.0.0.1:4200';
    const origin = 'https://mac-studio.tail4d2ab4.ts.net:4318';
    const host = new URL(origin).host;
    const fixture = await startFixture({ devOrigin });
    t.after(fixture.stop);
    const url = fixture.base.replace('http:', 'ws:') + '/api/ws';
    for (const rejected of [undefined, 'null', 'https://other.invalid', devOrigin + '0', 'http://localhost:4200',
      `http://${host}`, 'https://mac-studio.tail4d2ab4.ts.net', 'https://other.tail4d2ab4.ts.net:4318']) {
      const ws = new WebSocket(url, { origin: rejected, headers: { Host: host }, handshakeTimeout: 2000 });
      assert.match((await once(ws, 'error'))[0].message, /403/);
    }
    const badHost = new WebSocket(url, { origin, headers: { Host: 'other.invalid' }, handshakeTimeout: 2000 });
    assert.match((await once(badHost, 'error'))[0].message, /403/);
    const dev = new WebSocket(url, { origin: devOrigin, handshakeTimeout: 2000 });
    t.after(() => dev.terminate());
    await once(dev, 'open');
    for (const headers of [{ Host: host }, {}]) {
      const client = await connectSocket(t, fixture.base, { origin, headers });
      client.send({ type: 'call', id: 'read', op: 'settings.transport' });
      assert.equal((await client.next(frame => frame.id === 'read')).status, 200);
      client.send({ type: 'call', id: 'write', op: 'settings.transport.save', body: { transport: 'http' } });
      assert.equal((await client.next(frame => frame.id === 'write')).status, 200);
    }
    assert.match((await fetch(`${fixture.base}/`)).headers.get('content-security-policy'), /wss:\/\/mac-studio\.tail4d2ab4\.ts\.net:4318\b/);
  });

  test('Orphans forwards the expanded scope over HTTP and WebSocket on every cursor window', { timeout: 15_000 }, async t => {
    const data = orphansFixture();
    const fixture = await startFixture({ operations: data.operations, drain: { enabled: false }, repair: { enabled: false } });
    t.after(fixture.stop);
    const listCalls = () => fixture.calls.filter(call => call.name === 'gbrain_find_orphans').map(call => call.arguments);
    const defaultList = await fetch(fixture.base + '/api/orphans?include_pseudo=false').then(response => response.json());
    assert.equal(defaultList.total, 5);
    assert.ok(listCalls().every(args => !Object.hasOwn(args, 'include_pseudo')));
    const http = await fetch(fixture.base + '/api/orphans?include_pseudo=true').then(response => response.json());
    const socket = await connectSocket(t, fixture.base);
    socket.send({ type: 'call', id: 'expanded', op: 'orphans.list', query: { include_pseudo: 'true' } });
    const ws = await socket.next(frame => frame.id === 'expanded');
    assert.equal(ws.status, 200);
    assert.deepEqual(ws.data, http);
    assert.equal(http.state, 'complete');
    assert.equal(http.total, 9);
    assert.ok(http.pages.some(page => page.slug === data.atom.slug && page.linkable));
    assert.ok(http.pages.some(page => page.slug === data.render.slug && !page.linkable));
    const expandedCalls = listCalls().slice(3);
    assert.equal(expandedCalls.length, 10);
    assert.ok(expandedCalls.every(args => args.include_pseudo === true && args.mode === 'islanded' && !Object.hasOwn(args, 'source_id')));
    const cursors = [undefined, 'expanded:2', 'expanded:4', 'expanded:6', 'expanded:8'];
    assert.deepEqual(expandedCalls.map(args => args.cursor), [...cursors, ...cursors]);
    assert.equal(fixture.calls.some(call => call.name === 'gbrain_add_link'), false);
  });

  test('Orphans can link from the exact Atlas HTTPS origin only', { timeout: 15_000 }, async t => {
    const { operations, concept, target } = orphansFixture();
    const fixture = await startFixture({ operations });
    t.after(fixture.stop);
    const origin = 'https://mac-studio.tail4d2ab4.ts.net:4318';
    const body = { slug: concept.slug, sourceId: concept.source_id, targetSlug: target.slug,
      linkType: 'relates_to', requestId: randomUUID() };
    const post = headers => new Promise((resolve, reject) => {
      const req = request(fixture.base + '/api/orphans/link', { method: 'POST', headers: {
        Host: new URL(origin).host, Origin: origin, 'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin', ...headers,
      } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
    assert.equal(await post({ Origin: 'https://other.tail4d2ab4.ts.net:4318' }), 403);
    assert.equal(await post({ Host: new URL(fixture.base).host }), 403);
    assert.equal(await post({ 'Sec-Fetch-Site': 'same-site' }), 403);
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_add_link').length, 0);
    assert.equal(await post({}), 200);
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_add_link').length, 1);
  });

  test('Orphans uses all islanded windows, filters slug matches, and reconciles exact writes', { timeout: 15_000 }, async t => {
    const data = orphansFixture();
    const { operations, concept, note, project, uncertain, cross, target } = data;
    const fixture = await startFixture({ operations, drain: { enabled: false }, repair: { enabled: false } });
    t.after(fixture.stop);
    const { base } = fixture;
    const get = path => fetch(base + path).then(response => response.json());
    const post = (body, origin = base) => fetch(base + '/api/orphans/link', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const request = (page, targetSlug = target.slug) => ({ slug: page.slug, sourceId: page.source_id, targetSlug, linkType: 'relates_to', requestId: randomUUID() });
    const list = await get('/api/orphans');
    assert.equal(list.state, 'complete');
    assert.equal(list.linkTypes[0], 'relates_to');
    assert.ok(list.linkTypes.includes('mentions'));
    assert.deepEqual(list.pages.map(row => [row.slug, row.source_id]),
      [concept, note, cross, uncertain, project].map(row => [row.slug, row.source_id]));
    assert.equal(list.excluded, 4);
    assert.equal(list.connectorRendersExcluded, 2);
    assert.deepEqual(fixture.calls.filter(call => call.name === 'gbrain_find_orphans').map(call => call.arguments.cursor),
      [undefined, 'orphans:2', 'orphans:4']);
    const search = q => '/api/orphans/targets?' + new URLSearchParams({ q, slug: target.slug, sourceId: 'brain' });
    const candidates = await get(search('gbrain-atlas'));
    assert.deepEqual(candidates.pages, []);
    assert.deepEqual(candidates.hiddenPrefixes, ['attachments/']);
    const matches = await get(search('island'));
    assert.deepEqual(matches.pages.map(row => row.slug), [concept.slug, note.slug, project.slug]);
    assert.equal((await fetch(base + search('gbrain*'))).status, 400);
    assert.deepEqual(fixture.calls.filter(call => call.name === 'gbrain_find_pages').map(call => call.arguments.pattern),
      ['*gbrain-atlas*', '*island*']);

    assert.equal((await post(request(concept), 'https://remote.invalid')).status, 403);
    assert.equal((await post(request(cross))).status, 400);
    assert.equal((await post(request(note))).status, 409);
    assert.equal((await post(request(concept, 'projects/deleted-gbrain-atlas'))).status, 409);
    data.edges.push(data.edge(target, project));
    assert.equal((await post(request(project, concept.slug))).status, 409);
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_add_link').length, 0);

    assert.equal((await post({ ...request(concept), linkType: 'related_to' })).status, 400);
    data.writeMode('committed-but-failed');
    const first = { ...request(concept), linkType: 'mentions' };
    const paired = await Promise.all([post(first), post(first)]);
    assert.deepEqual(paired.map(response => response.status).sort(), [200, 409]);
    assert.equal((await paired.find(response => response.ok).json()).state, 'linked');
    assert.equal((await post(first)).status, 200);
    assert.equal(fixture.calls.find(call => call.name === 'gbrain_add_link').arguments.link_type, 'mentions');
    assert.equal((await post(request(concept))).status, 409);
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_add_link').length, 1);
    assert.ok(!(await get('/api/orphans')).pages.some(row => row.slug === concept.slug));

    data.writeMode('unverified');
    const lost = request(uncertain);
    const response = await post(lost);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).state, 'unverified');
    data.edges.push(data.edge(uncertain, target));
    assert.equal((await post({ ...lost, checkOnly: true })).status, 502);
    const attempt = fixture.calls.filter(call => call.name === 'gbrain_add_link').at(-1).arguments;
    data.edges.push(data.edge(uncertain, target, attempt.link_source, lost.linkType));
    assert.equal((await post({ ...lost, checkOnly: true })).status, 200);
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_add_link').length, 2);
  });

  test('source-qualified traversal and discovery use fixture MCP windows, evidence and local write gates', { timeout: 18000 }, async t => {
    const page = (slug, type, title, source_id = 'brain') => ({ slug, type, title, source_id });
    const project = page('projects/atlas', 'project', 'Atlas Engine');
    const strong = page('conversations/strong', 'conversation', 'Atlas Engine strong');
    const weak = page('conversations/weak', 'conversation', 'Atlas Engine review');
    const duplicate = page('concepts/duplicate', 'concept', 'Atlas Engine duplicate');
    const cross = page('conversations/cross', 'conversation', 'Atlas Engine cross', 'other');
    const ambiguous = page('conversations/ambiguous', 'conversation', 'Atlas Engine ambiguous');
    const other = { ...ambiguous, source_id: 'other' };
    const fillers = Array.from({ length: 101 }, (_, i) => page(`conversations/filler-${i}`, 'conversation', 'Filler', 'other'));
    const pages = [project, strong, weak, duplicate, cross, ambiguous, other, ...fillers];
    const edge = (from, to, link_type = '', link_source = '') => ({
      from_slug: from.slug, from_source_id: from.source_id, to_slug: to.slug, to_source_id: to.source_id, link_type, link_source,
    });
    const edges = [edge(project, duplicate), ...fillers.map(item => edge(item, project)), edge(fillers[0], fillers[1], 'related')];
    const envelope = (rows, diagnostics, notices) => ({ fixtureEnvelope: {
      content: [JSON.stringify(rows), ...diagnostics].map(text => ({ type: 'text', text })),
      ...(notices && { _meta: { gbrain_notices: notices } }),
    } });
    const links = (args, side) => {
      const rows = edges.filter(link => link[side + '_slug'] === args.slug && link[side + '_source_id'] === args.source_id);
      if (rows.length <= 100) return rows;
      if (args.cursor === 'next:100') return rows.slice(100);
      return envelope([...rows.slice(0, 99), { ...rows[99], truncated: true, next_cursor: 'next:100' }],
        ['[gbrain notice listing_truncated kind=info]\nMore edges.'], [{ code: 'listing_truncated', kind: 'info' }]);
    };
    let degraded = false;
    const fixture = await startFixture({ operations: {
      gbrain_list_pages: args => pages.filter(row => (!args.type || row.type === args.type) &&
        (!args.slug_prefix || row.slug.startsWith(args.slug_prefix))).slice(args.offset, args.offset + args.limit),
      gbrain_get_page: args => pages.find(row => row.slug === args.slug && (!args.source_id || row.source_id === args.source_id)) ?? { error: 'page_not_found' },
      gbrain_get_backlinks: args => links(args, 'to'),
      gbrain_get_links: args => links(args, 'from'),
      gbrain_query: args => {
        assert.equal(args.fields, 'full');
        assert.equal(args.explain, true);
        assert.equal(args.relational, false);
        assert.equal(args.expand, false);
        assert.ok(['concept', 'conversation'].includes(args.types?.[0]));
        const rows = (args.types[0] === 'concept' ? [duplicate] : [strong, weak, cross, ambiguous]).map(item => ({
          ...item, score: 0.90, explain: { raw_cosine: item === weak ? 0.68 : 0.94, ...(item === weak && { reason: 'weak_semantic' }) },
        }));
        return envelope(rows, ['[gbrain search]\nRanked results.', '[gbrain dates]\nNo date constraint.',
          ...(degraded ? ['[gbrain degraded: held_files]\nFiles held.'] : [])]);
      },
      gbrain_rank_entities: args => {
        assert.equal(args.direction, 'both');
        assert.deepEqual(args.types, ['project']);
        return { entities: [{ ...project, inbound: 101, outbound: 1, neighbors: 102 }], coverage: { state: 'complete' } };
      },
      gbrain_add_link: args => {
        assert.deepEqual(Object.keys(args).sort(), ['context', 'from', 'link_source', 'link_type', 'to']);
        edges.push(edge(pages.find(item => item.slug === args.from), project, args.link_type, args.link_source));
        return { status: 'ok' };
      },
    } });
    t.after(fixture.stop);
    const { base } = fixture;
    const post = (path, body, origin = base) => fetch(base + path, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const path = '/api/project-discovery';
    const connect = '/api/page/connections?slug=projects/atlas&sourceId=brain';
    const connectStream = connect.replace('/connections?', '/connections/stream?');
    await t.test('connected rejects invalid depth with an actionable stream failure or JSON 400', async () => {
      for (const depth of ['-1', '']) {
        const invalid = await fetch(base + connect + '&depth=' + depth);
        assert.equal(invalid.status, 400);
        const invalidBody = await invalid.json();
        const stream = await fetch(base + connectStream + '&depth=' + depth);
        assert.equal(stream.status, 200);
        assert.match(stream.headers.get('content-type'), /text\/event-stream/);
        const [event, data] = (await stream.text()).trim().split('\n');
        assert.equal(event, 'event: failed');
        assert.match(JSON.parse(data.slice(6)).error, /depth.*positive whole number.*all/i);
        assert.match(invalidBody.error, /depth.*positive whole number.*all/i);
      }
    });
    await t.test('descendants ignores irrelevant depth', async () => {
      const scope = '&mode=descendants';
      const expected = await fetch(base + connect + scope);
      assert.equal(expected.status, 200);
      const descendants = await fetch(base + connect + scope + '&depth=-1');
      assert.equal(descendants.status, 200);
      assert.deepEqual(await descendants.json(), await expected.json());
    });
    assert.equal((await fetch(base + connect + '&sourceId=other')).status, 400);
    const direct = await fetch(base + connect + '&depth=1&direction=incoming&linkType=');
    assert.equal(direct.status, 200);
    assert.equal((await direct.json()).nodes.length, 101);
    assert.ok(fixture.calls.some(call => call.name === 'gbrain_get_backlinks' && call.arguments.cursor === 'next:100'));
    const stream = await fetch(base + connectStream + '&direction=incoming&linkType=');
    assert.match(stream.headers.get('content-type'), /text\/event-stream/);
    const events = (await stream.text()).trim().split('\n\n').map(frame => {
      const [event, data] = frame.split('\n');
      return [event.slice(7), JSON.parse(data.slice(6))];
    });
    assert.equal(events[0][0], 'progress');
    assert.deepEqual(events.at(-1), ['done', { count: 101 }]);
    assert.equal(new Set(events.filter(([name]) => name === 'batch').flatMap(([, batch]) => batch.nodes.map(node => node.slug))).size, 101);
    const ranked = await fetch(base + '/api/graph/ranked-hubs?type=project');
    assert.deepEqual((await ranked.json()).coverage, { state: 'complete' });
    assert.equal((await post(path, { auto: true }, 'http://example.test')).status, 403);
    assert.equal((await post(path, { auto: true })).status, 202);
    assert.equal((await post(path, { auto: true })).status, 409);
    const finished = await until(async () => (await fetch(base + path)).json(), state => state.state !== 'running');
    assert.equal(finished.state, 'done');
    assert.equal(finished.count, 4);
    const bySlug = Object.fromEntries(finished.candidates.map(item => [item.from.slug, item]));
    assert.equal(bySlug[strong.slug].state, 'linked');
    assert.equal(bySlug[weak.slug].state, 'review');
    assert.equal(bySlug[cross.slug].state, 'blocked');
    assert.equal(bySlug[ambiguous.slug].state, 'blocked');
    const review = { id: bySlug[weak.slug].id };
    assert.equal((await post(path + '/link', review, 'http://example.test')).status, 403);
    assert.equal((await post(path + '/link', { ...review, from: cross.slug })).status, 400);
    assert.equal((await (await post(path + '/link', review)).json()).state, 'linked');
    assert.equal((await (await post(path + '/link', review)).json()).state, 'linked');
    assert.deepEqual(fixture.calls.filter(call => call.name === 'gbrain_add_link').map(call => call.arguments.from), [strong.slug, weak.slug]);
    degraded = true;
    edges.splice(edges.findIndex(row => row.from_slug === strong.slug), 1);
    assert.equal((await post(path, { auto: true })).status, 202);
    const partial = await until(async () => (await fetch(base + path)).json(), state => state.state !== 'running');
    assert.equal(partial.state, 'partial');
    assert.equal(partial.degraded, true);
    assert.equal(partial.candidates.find(item => item.from.slug === strong.slug).state, 'review');
    assert.equal((await post(path + '/link', review)).status, 404);
  });

  test('automatic drain requires a strict local POST and stops at fresh zero', async t => {
    const fixture = await startFixture({ operations: {
      gbrain_run_doctor: { checks: [{ name: 'extract_atoms_backlog', status: 'ok', details: { backlog: 0 } }] },
    } });
    t.after(fixture.stop);
    const { base } = fixture;
    assert.equal((await autoStatus(base))?.enabled, false);
    assert.equal((await setAuto(base, true, { origin: 'http://example.test' })).status, 403);
    assert.equal((await setAuto(base, true, { body: '{"enabled":true,"enabled":false}' })).status, 400);
    assert.equal((await setAuto(base, true, { body: '{"enabled":true,"cap":100}' })).status, 400);
    assert.equal((await setAuto(base, true, { encoding: 'gzip' })).status, 415);
    assert.equal(fixture.calls.filter(call => call.name === 'gbrain_run_doctor').length, 0);
    assert.equal((await setAuto(base, true)).status, 200);
    const stopped = await until(() => autoStatus(base), state => state?.enabled === false && state.backlog === 0);
    assert.match(stopped.reason, /zero/i);
    assert.equal(await fixture.submittedArgs(), null);
  });

  test('automatic extraction runs only the bounded link command when atoms are clear', async t => {
    const fixture = await startFixture({ drain: { linkBacklog: 4 }, operations: {
      gbrain_run_doctor: { checks: [{ name: 'extract_atoms_backlog', status: 'ok', details: { backlog: 0 } }] },
    } });
    t.after(fixture.stop);
    const client = await connectSocket(t, fixture.base);
    client.send({ type: 'subscribe', id: 'drain', topic: 'drain' });
    assert.equal((await client.next(frame => frame.id === 'drain')).data.auto.enabled, false);
    client.send({ type: 'call', id: 'enable', op: 'operations.drain.auto', body: { enabled: true } });
    assert.equal((await client.next(frame => frame.id === 'enable')).status, 200);
    await client.next(frame => frame.id === 'drain' && frame.data?.auto?.enabled === false && frame.data.auto.linkBacklog === 0);
    assert.deepEqual(await fixture.linkArgs(), ['extract', '--stale', '--source-id', 'brain', '--limit', '25', '--json']);
    assert.equal(await fixture.submittedArgs(), null);
    assert.equal(await fixture.repairArgs(), null);
  });

  test('automatic drain uses the bounded CLI, guards mode changes and leaves queued jobs intact on off', async t => {
    const fixture = await startFixture({ operations: {
      gbrain_run_doctor: { checks: [{
        name: 'extract_atoms_backlog', status: 'warn',
        details: { backlog: 12, backlog_by_source: [{ source_id: 'brain', backlog: 12 }] },
      }] },
    } });
    t.after(fixture.stop);
    const { base } = fixture;
    const client = await connectSocket(t, base);
    client.send({ type: 'subscribe', id: 'drain', topic: 'drain' });
    client.send({ type: 'call', id: 'enable', op: 'operations.drain.auto', body: { enabled: true } });
    assert.equal((await client.next(frame => frame.id === 'enable')).status, 200);
    await client.next(frame => frame.id === 'drain' && frame.data?.job?.state === 'queued');
    assert.equal((await runDrain(base)).status, 409);
    assert.equal((await runRepair(base)).status, 409);
    assert.equal((await fetch(`${base}/api/settings/transport`, {
      method: 'PUT', headers: { Origin: base, 'Content-Type': 'application/json' },
      body: '{"transport":"stdio"}',
    })).status, 409);
    const args = await fixture.submittedArgs();
    assert.deepEqual(args.slice(0, -2), [
      'jobs', 'submit', 'extract-atoms-drain', '--params', '{"sourceId":"brain","window":120}',
      '--queue', 'default', '--max-attempts', '1', '--timeout-ms', '600000', '--max-waiting', '1',
    ]);
    assert.equal(args.at(-2), '--idempotency-key');
    assert.match(args.at(-1), /^atlas-atom-/);
    assert.equal((await setAuto(base, false)).status, 200);
    assert.equal((await autoStatus(base)).enabled, false);
    assert.equal((await drainStatus(base)).job.state, 'queued');
    assert.equal(fixture.calls.some(call => call.name === 'gbrain_cancel_job'), false);
  });

  test('Atlas shutdown prevents a submission when the Doctor fixture is still responding', { timeout: 8000 }, async t => {
    const fixture = await startFixture({ drain: { autoBacklog: true }, operations: {
      gbrain_run_doctor: { checks: [{
        name: 'extract_atoms_backlog', status: 'warn',
        details: { backlog: 12, backlog_by_source: [{ source_id: 'brain', backlog: 12 }] },
      }] },
    } });
    t.after(fixture.stop);
    assert.equal((await setAuto(fixture.base, true)).status, 200);
    await until(() => fixture.calls, calls => calls.some(call => call.name === 'gbrain_run_doctor'));
    await fixture.stopApp();
    fixture.release.autoBacklog();
    assert.equal(await fixture.submittedArgs(), null);
    assert.equal(fixture.calls.some(call => call.name === 'gbrain_get_job_stats'), false);
  });
  async function finishedRepair(base) {
    const deadline = Date.now() + 5000;
    do {
      const state = await repairStatus(base);
      if (state.phase === 'finished') return state;
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    assert.fail('Repair never finished');
  }

  test('stale page repair runs in the background, rejects duplicates, and refreshes cached operations health', async (t) => {
    const { base, calls, stop, repairArgs } = await startFixture({ repair: { delayMs: 1000 } });
    t.after(stop);
    const health = () => fetch(`${base}/api/health/operations`).then(res => res.json());
    assert.deepEqual(await repairStatus(base), { configured: true, attempt: 0, phase: 'idle' });
    assert.deepEqual(calls, []);
    assert.equal((await health()).pages.stale.count, 3);
    const results = await Promise.all([runRepair(base), runRepair(base)]);
    assert.deepEqual(results.map(res => res.status).sort(), [202, 409]);
    assert.deepEqual(await results.find(res => res.status === 202).json(), { attempt: 1 });
    assert.deepEqual(await repairStatus(base), { configured: true, attempt: 1, phase: 'running' });
    assert.equal((await runRepair(base)).status, 409);
    assert.deepEqual(await finishedRepair(base), {
      configured: true, attempt: 1, phase: 'finished', process: 'exited', remaining: 0,
    });
    assert.equal(calls.filter(call => call.name === 'gbrain_get_health').length, 3);
    const argv = await repairArgs();
    assert.ok(argv.includes('--oneshot'));
    assert.match(argv.at(-1), /gbrain extract --stale --dry-run --json/);
    assert.equal((await health()).pages.stale.count, 0);
    assert.equal((await runRepair(base)).status, 409);
    assert.deepEqual(await repairStatus(base), { configured: true, attempt: 2, phase: 'blocked', reason: 'no-stale' });
  });

  test('stale page repair rejects origin, body, media type, and encoding violations before preflight', async (t) => {
    const { base, calls, stop, repairArgs } = await startFixture();
    t.after(stop);
    assert.equal((await runRepair(base, { origin: 'https://other.invalid' })).status, 403);
    assert.equal((await runRepair(base, { site: 'cross-site' })).status, 403);
    assert.equal((await runRepair(base, { type: 'text/plain' })).status, 415);
    assert.equal((await runRepair(base, { encoding: 'gzip' })).status, 415);
    assert.equal((await runRepair(base, { body: ' '.repeat(1025) })).status, 413);
    for (const body of ['', '[]', 'null', '{"query":"private"}', '{', '{}{}']) {
      const response = await runRepair(base, { body });
      assert.equal(response.status, 400);
      assert.doesNotMatch(await response.text(), /private|query/);
    }
    assert.deepEqual(calls, []);
    assert.equal(await repairArgs(), null);
  });

  test('a quarantine warning admits repair at zero stale pages only when the drain queue is clear', async (t) => {
    for (const busy of [false, true]) {
      const { base, stop, repairArgs } = await startFixture({
        repair: { before: 0 },
        operations: { gbrain_quarantine_list: { count: 1, truncated: true, rows: [{ slug: 'fixture/private-flagged' }] } },
        drain: { jobs: busy ? [{ id: 21, name: 'extract-atoms-drain', status: 'waiting', created_at: '2026-03-01T12:00:00Z' }] : [] },
      });
      t.after(stop);
      const response = await runRepair(base);
      assert.equal(response.status, busy ? 409 : 202);
      assert.doesNotMatch(await response.text(), /private-flagged/);
      if (busy) {
        assert.equal(await repairArgs(), null);
      } else {
        await finishedRepair(base);
        assert.doesNotMatch((await repairArgs()).at(-1), /private-flagged/);
      }
    }
  });

  test('graph HTTP and stream follow MCP link windows and report incomplete pages', async t => {
    const edge = (from, to, link_type) => ({ from_slug: from, to_slug: to, link_type });
    const window = (rows, metadata) => ({ fixtureEnvelope: {
      content: [JSON.stringify(rows), '[gbrain notice listing_truncated kind=info]\nMore edges.']
        .map(text => ({ type: 'text', text })),
      ...(metadata && { _meta: { gbrain_notices: [{ code: 'listing_truncated', kind: 'info' }] } }),
    } });
    const { base, stop } = await startFixture({ operations: {
      gbrain_get_links: ({ slug, cursor }) => {
        if (slug === later.slug) return window([], false);
        if (!cursor) return window([{ ...edge(sample.slug, later.slug, 'first'), next_cursor: 'next' }], true);
        return [edge(sample.slug, later.slug, 'second')];
      },
    } });
    t.after(stop);
    const graph = await (await fetch(base + '/api/graph?showLinks=true')).json();
    assert.deepEqual(graph.links.map(link => link.type), ['first', 'second']);
    assert.equal(graph.linkErrors, 1);
    const stream = await (await fetch(base + '/api/graph/links')).text();
    const batch = JSON.parse(/event: batch\ndata: (.+)/.exec(stream)[1]);
    assert.deepEqual(batch, { links: graph.links, linkErrors: 1 });
    assert.match(stream, /event: done/);
  });

  test('date-field selection reaches the page and link endpoints and detail includes creation date', async t => {
    const { base, graphCalls, stop } = await startFixture();
    t.after(stop);
    const range = 'start=2026-03-01&end=2026-03-01';
    const readGraph = async query => (await fetch(`${base}/api/graph?${range}${query}`)).json();
    const updated = await readGraph('');
    const created = await readGraph('&dateField=created');
    assert.deepEqual(updated.pages.map(p => p.slug), [sample.slug]);
    assert.deepEqual(created.pages.map(p => p.slug), [later.slug]);
    assert.equal(created.dateField, 'created');
    const stream = await (await fetch(`${base}/api/graph/links?${range}&dateField=created`)).text();
    assert.match(stream, /event: done/);
    assert.deepEqual(graphCalls.filter(c => c.name === 'get_links').map(c => c.arguments.slug), [later.slug]);
    const detail = await (await fetch(`${base}/api/page?slug=${encodeURIComponent(later.slug)}`)).json();
    assert.equal(detail.page.createdAt, later.created_at);
    assert.equal(detail.page.updatedAt, later.updated_at);
  });

  for (const scenario of [
    { name: 'no stale pages', options: { before: 0 }, status: 409, reason: 'no-stale' },
    { name: 'unknown stale count', options: { before: null }, status: 503, reason: 'health-unavailable' },
    { name: 'denied health', operations: { gbrain_get_health: 'denied' }, status: 503, reason: 'health-unavailable' },
    { name: 'untrusted MCP', options: { trusted: false }, status: 503 },
    { name: 'CLI opt-out', options: { enabled: false }, status: 503 },
  ]) {
    test(`stale page repair fails closed for ${scenario.name}`, async (t) => {
      const { base, calls, stop, repairArgs } = await startFixture({ repair: scenario.options, operations: scenario.operations });
      t.after(stop);
      const response = await runRepair(base);
      assert.equal(response.status, scenario.status);
      assert.doesNotMatch(await response.text(), /private|fake-hermes/);
      assert.equal(await repairArgs(), null);
      const state = await repairStatus(base);
      assert.equal(state.configured, Boolean(scenario.reason));
      assert.equal(state.reason, scenario.reason);
      assert.deepEqual(calls.map(call => call.name).sort(), scenario.reason
        ? ['gbrain_get_health', 'gbrain_list_jobs', 'gbrain_quarantine_list'] : []);
    });
  }

  for (const scenario of [
    { name: 'spawn failure', options: { missingCli: true }, outcome: 'spawn-failed', remaining: 3 },
    { name: 'nonzero exit', options: { exitCode: 8 }, outcome: 'failed', remaining: 0 },
    { name: 'zero exit with stale pages remaining', options: { remaining: 2 }, outcome: 'exited', remaining: 2 },
    { name: 'zero exit with unknown readback', options: { remaining: 'private' }, outcome: 'exited', remaining: null },
  ]) {
    test(`stale page repair preserves independent process and health evidence for ${scenario.name}`, async (t) => {
      const { base, calls, stop } = await startFixture({ repair: scenario.options });
      t.after(stop);
      assert.equal((await runRepair(base)).status, 202);
      assert.deepEqual(await finishedRepair(base), {
        configured: true, attempt: 1, phase: 'finished', process: scenario.outcome, remaining: scenario.remaining,
      });
      assert.equal(calls.filter(call => call.name === 'gbrain_get_health').length, 2);
    });
  }

  test('atom drain verifies an exact fixed-argv submission and rejects concurrent and later duplicates', async (t) => {
    const { base, calls, stop, submittedArgs } = await startFixture({ drain: { source: 'fixture-source' } });
    t.after(stop);
    const health = () => fetch(`${base}/api/health/operations`).then(res => res.json());
    assert.equal((await health()).drain.latest.state, 'inactive');
    const results = await Promise.all([runDrain(base), runDrain(base)]);
    assert.deepEqual(results.map(res => res.status).sort(), [202, 409]);
    assert.deepEqual(await results.find(res => res.status === 202).json(), { jobId: 501 });
    assert.deepEqual(await submittedArgs(), [
      'jobs', 'submit', 'extract-atoms-drain', '--params', '{"sourceId":"fixture-source","window":120}',
      '--queue', 'default', '--max-attempts', '1', '--timeout-ms', '600000',
    ]);
    assert.deepEqual(calls.filter(call => call.name === 'gbrain_get_job'),
      [{ name: 'gbrain_get_job', arguments: { id: 501 } }]);
    assert.equal((await health()).drain.latest.state, 'active');
    assert.equal((await runDrain(base)).status, 409);
  });

  test('atom drain refuses a cross-origin, non-JSON, missing, or nonempty body before touching GBrain', async (t) => {
    const { base, calls, stop, submittedArgs } = await startFixture();
    t.after(stop);
    assert.equal((await runDrain(base, { origin: 'https://other.invalid' })).status, 403);
    assert.equal((await runDrain(base, { site: 'cross-site' })).status, 403);
    assert.equal((await runDrain(base, { type: 'text/plain' })).status, 415);
    for (const body of ['', '[]', 'null', '{"sourceId":"private"}', '{']) {
      const response = await runDrain(base, { body });
      assert.equal(response.status, 400);
      assert.doesNotMatch(await response.text(), /private|sourceId/);
    }
    assert.deepEqual(calls, []);
    assert.equal(await submittedArgs(), null);
  });

  const existing = (id, status, created_at = new Date().toISOString()) =>
    ({ id, status, name: 'extract-atoms-drain', created_at, data: { sourceId: 'other-source' } });

  test('tracks the exact manual job across reads and caches the terminal outcome', async (t) => {
    const { base, calls, setManualJob, stop } = await startFixture({
      drain: { jobs: [existing(777, 'completed', '2020-01-01T00:00:00Z')] },
    });
    t.after(stop);
    const read = () => drainStatus(base);
    assert.deepEqual(await read(), { job: null, repairLock: 'clear' });
    const idleCalls = calls.length;
    assert.deepEqual(await read(), { job: null, repairLock: 'clear' });
    assert.equal(calls.length, idleCalls);
    assert.deepEqual(await (await runDrain(base)).json(), { jobId: 501 });
    assert.deepEqual(await read(), { job: { id: 501, state: 'queued' }, repairLock: 'pending' });
    setManualJob('active');
    assert.deepEqual(await until(read, status => status.job?.state === 'running'),
      { job: { id: 501, state: 'running' }, repairLock: 'pending' });
    assert.equal((await runRepair(base)).status, 409);
    setManualJob('completed');
    const terminal = { job: { id: 501, state: 'completed' }, repairLock: 'clear' };
    assert.deepEqual(await until(read, status => status.job?.state === 'completed'), terminal);
    const terminalCalls = calls.length;
    assert.deepEqual(await Promise.all([read(), read()]), [terminal, terminal]);
    assert.equal(calls.length, terminalCalls);
    const jobReads = calls.filter(call => call.name === 'gbrain_get_job');
    assert.equal(jobReads.length, 3);
    assert.ok(jobReads.every(call => call.arguments.id === 501));
    assert.equal((await runRepair(base)).status, 202);
  });

  for (const [state, upstream, result] of [
    ['deferred', 'completed', { status: 'skipped', deferred: true, detail: 'private' }],
    ['dead', 'dead'], ['cancelled', 'cancelled'], ['unavailable', 'active'],
  ]) {
    test(`tracks the accepted manual job as ${state}`, async (t) => {
      const { base, setManualJob, hideManualJob, stop } = await startFixture();
      t.after(stop);
      assert.equal((await runDrain(base)).status, 202);
      setManualJob(upstream, result);
      if (state === 'unavailable') hideManualJob();
      const status = await until(() => drainStatus(base), status => status.job?.state === state);
      assert.deepEqual(status, { job: { id: 501, state }, repairLock: state === 'unavailable' ? 'pending' : 'clear' });
    });
  }

  test('atom submission holds the cross-operation slot through readback and ambiguous acceptance uses the fresh queue', async (t) => {
    const { base, calls, release, repairArgs, stop } = await startFixture({
      drain: { drainVerification: true, readback: { id: 502 } },
    });
    t.after(stop);
    const submit = runDrain(base);
    try {
      await until(() => calls.some(call => call.name === 'gbrain_get_job'), Boolean);
      assert.deepEqual(await drainStatus(base), { job: null, repairLock: 'submitting' });
      assert.equal((await runRepair(base)).status, 409);
    } finally {
      release.drainVerification();
    }
    assert.equal((await submit).status, 502);
    assert.equal((await runRepair(base)).status, 409);
    assert.deepEqual(await drainStatus(base), { job: null, repairLock: 'pending' });
    assert.equal(await repairArgs(), null);
  });

  test('atom POST loses to stale repair during preflight, execution, and verification', async (t) => {
    const { base, release, submittedArgs, stop } = await startFixture({
      repair: { repairPreflight: true, repairVerification: true, delayMs: 1000 },
    });
    t.after(stop);
    const repair = runRepair(base);
    try {
      await until(() => repairStatus(base), state => state.phase === 'preflight');
      assert.equal((await drainStatus(base)).repairLock, 'repairing');
      assert.equal((await runDrain(base)).status, 409);
      release.repairPreflight();
      assert.equal((await repair).status, 202);
      assert.equal((await runDrain(base)).status, 409);
      await until(() => repairStatus(base), state => state.phase === 'verifying');
      assert.equal((await runDrain(base)).status, 409);
      assert.equal(await submittedArgs(), null);
    } finally {
      release.repairPreflight();
      release.repairVerification();
    }
    await finishedRepair(base);
    assert.equal((await runDrain(base)).status, 202);
  });

  for (const state of ['waiting', 'active', 'delayed', 'waiting-children', 'paused']) {
    test(`stale repair POST refuses an external ${state} drain without a manual receipt`, async (t) => {
      const jobs = [];
      const { base, repairArgs, stop } = await startFixture({ drain: { jobs } });
      t.after(stop);
      assert.equal((await drainStatus(base)).repairLock, 'clear');
      // The write must ignore the cached clear observation.
      jobs.push(existing(777, state, '2020-01-01T00:00:00Z'));
      assert.equal((await runRepair(base)).status, 409);
      assert.deepEqual(await drainStatus(base), { job: null, repairLock: 'pending' });
      assert.equal(await repairArgs(), null);
    });
  }

  test('stale repair fails closed without full queue visibility', async (t) => {
    const { base, repairArgs, stop } = await startFixture({ operations: { gbrain_get_job_stats: 'denied' } });
    t.after(stop);
    assert.equal((await runRepair(base)).status, 503);
    assert.deepEqual(await drainStatus(base), { job: null, repairLock: 'unavailable' });
    assert.equal(await repairArgs(), null);
  });
  const cases = [
    { name: 'daily cap', status: 409, budget: '0.30', jobs: [existing(1, 'completed')] },
    { name: 'zero daily cap', status: 409, budget: '0' },
    { name: 'invalid daily cap', status: 503, budget: 'private' },
    ...['delayed', 'waiting-children', 'paused', 'active', 'waiting'].map(state => ({
      name: `old ${state} drain`, status: 409,
      jobs: [existing(1, 'completed'), existing(2, state, '2020-01-01T00:00:00Z')],
    })),
    { name: 'incomplete enumeration', status: 503, budget: '100',
      jobs: Array.from({ length: 100 }, (_, id) => existing(id + 1, 'completed')) },
    { name: 'denied MCP', status: 503, operations: { gbrain_list_jobs: 'denied' } },
    { name: 'partial MCP response', status: 503, operations: { gbrain_list_jobs: { truncated: true, jobs: [] } } },
    { name: 'untrusted MCP override', status: 503, trusted: false },
    { name: 'CLI opt-out', status: 503, enabled: false },
  ];
  for (const scenario of cases) {
    test(`atom drain fails closed for ${scenario.name}`, async (t) => {
      const { base, stop, submittedArgs } = await startFixture({
        operations: scenario.operations, budget: scenario.budget, drain: scenario,
      });
      t.after(stop);
      const response = await runDrain(base);
      assert.equal(response.status, scenario.status);
      assert.doesNotMatch(await response.text(), /private|jobId|other-source/);
      assert.equal(await submittedArgs(), null);
    });
  }

  test('atom drain with mismatched readback returns a sanitized uncertain outcome and does not retry', async (t) => {
    const { base, stop, calls, submittedArgs } = await startFixture({ drain: { readback: { id: 502 } } });
    t.after(stop);
    const response = await runDrain(base);
    assert.equal(response.status, 502);
    const message = await response.text();
    assert.match(message, /could not be verified/i);
    assert.doesNotMatch(message, /private|501|502(?=")|jobId|fixture/);
    assert.ok(await submittedArgs());
    assert.equal(calls.filter(call => call.name === 'gbrain_get_job').length, 1);
    assert.equal((await runDrain(base)).status, 409);
  });

  test('live backlog endpoint coalesces reads and returns only the page count', async (t) => {
    const fixture = await startFixture({ operations: {
      gbrain_run_doctor: { checks: [{ name: 'extract_atoms_backlog', status: 'ok', details: { backlog: 42, private: 'not exposed' } }] },
    } });
    t.after(fixture.stop);
    const responses = await Promise.all([1, 2].map(() => fetch(`${fixture.base}/api/operations/atom-drain/backlog`)));
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), { backlog: 42 });
    }
    assert.deepEqual(fixture.calls.map(call => call.name), ['gbrain_run_doctor']);
  });

  test('operations coalesce and cache read-only MCP calls while preserving legacy health', async (t) => {
    const now = new Date();
    const midnight = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
    const old = '2020-01-01T00:00:00.000Z';
    const job = { name: 'extract-atoms-drain', created_at: midnight };
    const operations = {
      gbrain_get_brain_identity: { engine: 'postgres', version: 'private version' },
      gbrain_get_health: { stale_pages: 0, missing_embeddings: 2, migrations: { pending: [], partial: [], wedged: [] } },
      gbrain_get_status_snapshot: { sync: { sources: [
        { staleness_class: 'fresh', local_path: '/private/path', last_sync_at: now.toISOString() },
        { staleness_class: 'stale', local_path: '/private/path2', last_sync_at: old },
        { staleness_class: 'unknown', local_path: '/private/path3', last_sync_at: null },
        { staleness_class: 'unknown', local_path: null, last_sync_at: null },
      ], unacknowledged_failures: 0 } },
      gbrain_run_doctor: { checks: [
        { name: 'extract_atoms_backlog', status: 'ok', details: { backlog: 9, pack_declares_phase: false } },
        { name: 'links_extraction_lag', status: 'ok', details: { stale: 0 } },
        { name: 'schema_version', status: 'ok' },
        { name: 'schema_pack_active', status: 'warn', message: 'private schema error' },
      ] },
      gbrain_get_job_stats: { wedged: true },
      gbrain_list_jobs: [
        { ...job, id: 2, status: 'failed', data: { retryRequestId: 'private retry' }, error_text: 'private job error' },
        { ...job, id: 1, status: 'completed', idempotency_key: 'autopilot-extract-atoms-drain:private-id:2026-03-01',
          result: { phase: 'extract_atoms', status: 'ok', failure_count: 1, failures: [{ source: 'private slug' }] } },
        { ...job, id: 3, status: 'active', created_at: old },
      ],
      gbrain_quarantine_list: { count: 1, truncated: true, rows: [{ slug: 'private flagged slug' }] },
    };
    const { base, calls, stop } = await startFixture({ operations, budget: '' });
    t.after(stop);
    async function read() {
      const response = await fetch(`${base}/api/health/operations`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    }
    const [health, joined] = await Promise.all([read(), read()]);
    assert.deepEqual(health, joined);
    assert.deepEqual(await read(), health);
    assert.deepEqual(calls.map(c => c.name).sort(), Object.keys(operations).sort());
    assert.deepEqual(calls.find(c => c.name === 'gbrain_list_jobs').arguments, { name: job.name, limit: 100 });
    assert.deepEqual(calls.find(c => c.name === 'gbrain_quarantine_list').arguments, { include_flagged: true, limit: 1 });
    assert.equal(health.engine.message, 'PostgreSQL connection confirmed.');
    assert.equal(health.sync.freshness.state, 'danger');
    assert.deepEqual(health.sync.freshness.counts, { fresh: 1, stale: 1, unknown: 1 });
    assert.equal(health.sync.freshness.at, now.toISOString());
    assert.equal(health.queue.state, 'danger');
    assert.equal(health.drain.backlog.count, 9);
    assert.deepEqual(health.drain.budget, { state: 'healthy', message: 'Daily submissions under the documented $2 default cap.', count: 2, cap: 6, lowerBound: false });
    assert.equal(health.drain.latest.origin, 'Manual retry');
    assert.equal(health.pages.extractionFailures.count, 1);
    assert.equal(health.pages.flagged.lowerBound, true);
    assert.equal(health.pages.embeddings.count, 2);
    assert.equal(health.schema.checks.state, 'danger');
    assert.doesNotMatch(JSON.stringify(health), /private/);
    assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { connected: true, stats: { page_count: 2 } });
  });

  test('operations isolate available diagnostics from denied, malformed and incomplete MCP replies', async (t) => {
    const today = new Date().toISOString();
    const operations = {
      gbrain_get_brain_identity: { engine: 'pglite' },
      gbrain_get_health: { stale_pages: 7, missing_embeddings: '-1', migrations: { error: 'private' } },
      gbrain_get_status_snapshot: { sync: { sources: [{ staleness_class: 'fresh', local_path: '/private', last_sync_at: '2026-02-30T00:00:00Z' }], unacknowledged_failures: 3 } },
      gbrain_run_doctor: 'denied',
      gbrain_get_job_stats: { wedged: false },
      gbrain_list_jobs: Array.from({ length: 100 }, (_, id) => ({
        id: id + 1, name: 'extract-atoms-drain', status: 'dead', created_at: today, error_text: 'private failed page',
      })),
      gbrain_quarantine_list: { count: 0, truncated: true },
    };
    const { base, stop } = await startFixture({ operations, budget: '0.9' });
    t.after(stop);
    const health = await (await fetch(`${base}/api/health/operations`)).json();
    assert.equal(health.sync.freshness.state, 'unknown');
    assert.equal(health.sync.failures.count, 3);
    assert.equal(health.queue.state, 'healthy');
    assert.equal(health.drain.applicability.state, 'inactive');
    assert.equal(health.drain.budget.cap, 3);
    assert.equal(health.drain.budget.count, 100);
    assert.equal(health.drain.budget.lowerBound, true);
    assert.match(health.drain.budget.message, /operator-supplied/);
    assert.equal(health.pages.stale.count, 7);
    assert.equal(health.pages.linkLag.state, 'unknown');
    assert.equal(health.pages.embeddings.state, 'unknown');
    assert.equal(health.pages.flagged.state, 'unknown');
    assert.equal(health.pages.extractionFailures.state, 'unknown');
    assert.equal(health.schema.migrations.state, 'unknown');
    assert.doesNotMatch(JSON.stringify(health), /private/);
  });

  test('graph stream sends each page batch and reuses the listing for links', { timeout: 25000 }, async t => {
    const extraPages = Array.from({ length: 205 }, (_, i) => ({ ...sample, slug: `stream-${i}` }));
    const { base, graphCalls, stop } = await startFixture({ extraPages });
    t.after(stop);
    const response = await fetch(`${base}/api/graph/stream`, { signal: AbortSignal.timeout(22000) });
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      text += decoder.decode(value, { stream: true });
    }
    assert.match(text.split('\n\n')[0], /^event: pages\n/);
    assert.equal(graphCalls.some(c => c.name === 'list_pages' && c.arguments.offset === 200), false);
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    const events = text.trim().split('\n\n').map(frame => {
      const [event, data] = frame.split('\n');
      return [event.slice(7), JSON.parse(data.slice(6))];
    });
    assert.deepEqual(events.filter(([name]) => name === 'pages').map(([, data]) => data.pages.length), [100, 100, 7]);
    assert.equal(new Set(events.filter(([name]) => name === 'pages').flatMap(([, data]) => data.pages.map(page => page.slug))).size, 207);
    assert.deepEqual(events.map(([name]) => name), ['pages', 'pages', 'pages', 'pages-done', 'batch', 'batch', 'batch', 'done']);
    assert.deepEqual(graphCalls.filter(c => c.name === 'list_pages').map(c => c.arguments.offset), [0, 100, 200]);
    assert.equal(graphCalls.filter(c => c.name === 'get_links').length, 207);
  });

  test('Trash restores the exact tombstone and history filters snapshots from other sources', async (t) => {
    const slug = 'notes/recovery-fixture', sourceId = 'brain', deletedAt = '2026-12-15T20:00:00.000Z';
    const target = { slug, source_id: sourceId, id: 700, title: 'Recovery fixture' };
    let page = { ...target, revision: 'r1', deleted_at: deletedAt };
    const { base, calls, stop } = await startFixture({ operations: {
      gbrain_list_pages: () => [page, { ...target, id: 701, source_id: 'other' }],
      gbrain_get_page: args => args.source_id === sourceId && (args.include_deleted || !page.deleted_at) ? page : { error: 'page_not_found' },
      gbrain_restore_page: args => {
        assert.equal(args.slug, slug);
        assert.equal(args.source_id, sourceId);
        assert.equal(args.expected_revision, 'r1');
        assert.equal(args.detach, undefined);
        page = { ...target, revision: 'r2' };
        return { status: 'restored' };
      },
      gbrain_get_versions: () => [
        { page_id: 701, snapshot_at: deletedAt, title: 'Other source' },
        { page_id: 700, snapshot_at: deletedAt, title: 'Earlier title', replaced_because: 'Edited' },
      ],
    } });
    t.after(stop);
    const getTrash = async () => (await fetch(`${base}/api/trash`)).json();
    const restore = (origin, at) => fetch(`${base}/api/trash/restore`, { method: 'POST', headers: {
      Origin: origin, 'Content-Type': 'application/json',
    }, body: JSON.stringify({ slug, sourceId, deletedAt: at }) });
    assert.deepEqual((await getTrash()).items, [{ slug, sourceId, title: target.title, deletedAt }]);
    assert.equal((await restore('https://elsewhere.example', deletedAt)).status, 403);
    assert.equal((await restore(base, '2026-12-15T19:00:00Z')).status, 409);
    assert.equal(calls.filter(call => call.name === 'gbrain_restore_page').length, 0);
    const restored = await restore(base, deletedAt);
    assert.equal(restored.status, 204, await restored.text());
    assert.deepEqual((await getTrash()).items, []);
    const response = await fetch(`${base}/api/page/history?${new URLSearchParams({ slug, sourceId })}`);
    assert.deepEqual(await response.json(), { partial: true, versions: [{ at: deletedAt, title: 'Earlier title', reason: 'Edited' }] });
  });

  test('malformed report resolves exact pages and manual edits require origin and revision', async (t) => {
    let revision = 'rev-1';
    let content = '---\ntitle: Review fixture\n---\nOriginal text\n';
    const slug = 'notes/review-fixture', sourceId = 'brain';
    const { base, calls, stop } = await startFixture({ operations: {
      gbrain_list_jobs: [{ id: 401, name: 'extract-atoms-drain', status: 'completed', created_at: '2026-12-14T23:20:00Z', data: { sourceId }, result: {
        phase: 'extract_atoms', failure_count: 3, omitted_failure_count: 0, failures: [
          { source: slug, reason: 'malformed model output: private provider text' },
          { source: '/private/transcript.jsonl', reason: 'malformed model output: private' },
          { source: 'notes/other-source', reason: 'The accepted atom extraction produced malformed output.' },
        ],
      } }],
      gbrain_get_page: args => ({ slug: args.slug, source_id: args.slug === slug ? sourceId : 'other', title: 'Review fixture', revision, content }),
      gbrain_edit_page: args => {
        assert.equal(args.source_id, sourceId);
        assert.equal(args.expected_revision, revision);
        assert.equal(args.refuse_lowering, true);
        const [edit] = args.edits;
        content = content.replace(edit.old_text, edit.new_text);
        revision = 'rev-2';
        return { state: 'committed', outcome: { revision } };
      },
    } });
    t.after(stop);
    const report = await (await fetch(`${base}/api/operations/malformed-pages`)).json();
    assert.equal(report.incomplete, false);
    assert.deepEqual(report.items.map(item => item.target), [{ slug, sourceId }, null, null]);
    assert.doesNotMatch(JSON.stringify(report), /private/);
    const endpoint = `${base}/api/page/markdown`;
    const query = new URLSearchParams({ slug, sourceId, revision });
    assert.deepEqual(await (await fetch(`${endpoint}?${query}`)).json(), { content });
    const changed = content.replace('Original', 'Revised');
    const save = (origin, rev) => fetch(endpoint, { method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug, sourceId, revision: rev, content: changed }) });
    assert.equal((await save('https://elsewhere.example', revision)).status, 403);
    assert.equal((await save(base, 'stale')).status, 409);
    assert.equal(calls.filter(call => call.name === 'gbrain_edit_page').length, 0);
    const response = await save(base, revision);
    assert.equal(response.status, 204, await response.text());
    assert.equal(content, changed);
  });

  test('filtered graph and stream match, and deletion verifies the exact fixture tombstone', { timeout: 12000 }, async (t) => {
    const { base, calls, graphCalls, stop } = await startFixture();
    t.after(stop);
    const url = `${base}/api/page?slug=${encodeURIComponent(sample.slug)}`;
    const range = 'start=2026-03-01&end=2026-03-01';
    const graph = async () => (await fetch(`${base}/api/graph?${range}`)).json();
    assert.deepEqual((await graph()).pages.map(p => p.slug), [sample.slug]);
    const stream = await (await fetch(`${base}/api/graph/links?${range}`)).text();
    assert.match(stream, /event: done/);
    assert.deepEqual(graphCalls.filter(c => c.name === 'get_links').map(c => c.arguments.slug), [sample.slug]);
    assert.equal((await fetch(`${base}/api/graph?start=2026-02-29`)).status, 400);
    assert.equal((await fetch(`${base}/api/graph/links?start=2026-03-02&end=2026-03-01`)).status, 400);
    const detail = await (await fetch(url)).json();
    assert.equal(detail.revision, sample.revision);
    const target = { slug: detail.page.slug, sourceId: detail.page.sourceId, revision: detail.revision };
    const remove = (origin, body = target, site = 'same-origin') => fetch(`${base}/api/page`, {
      method: 'DELETE', headers: { Origin: origin, 'Content-Type': 'application/json', 'Sec-Fetch-Site': site }, body: JSON.stringify(body),
    });
    assert.equal((await remove('https://unrelated.example')).status, 403);
    assert.equal((await remove(base, target, 'cross-site')).status, 403);
    assert.equal((await remove(base, { ...target, revision: 'stale' })).status, 409);
    assert.equal(calls.filter(c => c.name === 'gbrain_delete_page').length, 0);
    const deletion = await remove(base);
    assert.equal(deletion.status, 204, await deletion.text());
    const index = calls.findIndex(c => c.name === 'gbrain_delete_page');
    const { request_id, ...args } = calls[index].arguments;
    assert.match(request_id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(args, { slug: sample.slug, source_id: sample.source_id, expected_revision: sample.revision, purge: false });
    assert.deepEqual(calls[index + 1], { name: 'gbrain_get_page', arguments: { slug: sample.slug, source_id: sample.source_id, include_deleted: true } });
    assert.equal((await fetch(url)).status, 404);
    assert.deepEqual((await graph()).pages, []);
    assert.equal((await fetch(`${base}/api/page?slug=${encodeURIComponent(later.slug)}`)).status, 200);
  });
}
