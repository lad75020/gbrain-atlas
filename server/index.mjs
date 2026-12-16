import express from 'express';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { createGBrainClient, asPage, asLink, configuredMcpUrl, defaultMcpUrl } from './gbrain.mjs';
import { loadAllPages, loadAllLinks, parseDateRange } from './graph.mjs';
import { createGraphStdioPool } from './graph-stdio.mjs';
import { createSettings } from './settings.mjs';
import { createAtomDrain } from './atom-drain.mjs';
import { createDrainInterlock } from './drain-health.mjs';
import { createStalePageRepair } from './stale-page-repair.mjs';
import { atlasPerformance } from './performance.mjs';
import { createLinkExtraction } from './link-extraction.mjs';
import { editableMarkdown, exactPage, malformedReport, markdownChange, validSlug, validSource } from './malformed-pages.mjs';
import { listTrash, matchesPage, pageHistory } from './page-recovery.mjs';

import { rankHubs, traverse, validGraphSlug } from './connections.mjs';
import { createProjectDiscovery } from './project-discovery.mjs';

const app = express();
app.disable('x-powered-by');
app.use(atlasPerformance.middleware.bind(atlasPerformance));
app.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  next();
});

function route(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
}

let settings, graph;
const graphRoute = fn => route(async (req, res) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    await fn(req, res, graph.call, AbortSignal.any([controller.signal, graph.signal]));
  } finally {
    res.off('close', abort);
    abort();
  }
});
const brainRoute = fn => route((req, res) => settings.readBrain(brain => fn(req, res, brain)));
const httpWrite = fn => route((req, res) => settings.writeHttp(
  () => fn(req, res),
  (status, error) => res.status(status).json({ error }),
));

app.get('/api/health', brainRoute(async (_req, res, { call }) => {
  const stats = await call('get_stats');
  res.json({ connected: true, stats });
}));

app.get('/api/health/operations', brainRoute(async (_req, res, { health }) => {
  res.json(await health());
}));

app.get('/api/graph', graphRoute(async (req, res, call, signal) => {
  const type = req.query.type;
  if (type !== undefined && (typeof type !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(type))) return res.status(400).json({ error: 'Invalid type' });
  const showLinks = req.query.showLinks;
  if (showLinks !== undefined && showLinks !== 'true' && showLinks !== 'false') return res.status(400).json({ error: 'Invalid showLinks' });
  const preview = req.query.preview;
  if (preview !== undefined && preview !== 'true' && preview !== 'false') return res.status(400).json({ error: 'Invalid preview' });
  const range = parseDateRange(req.query.start, req.query.end, req.query.dateField);
  if (!range) return res.status(400).json({ error: 'Invalid date range or date field' });
  const pagesDone = atlasPerformance.stage('pages');
  const pages = await loadAllPages(call, type, { preview: preview === 'true', signal, range });
  pagesDone();
  const linksDone = atlasPerformance.stage('links');
  const { links, linkErrors } = showLinks === 'true' ? await loadAllLinks(call, pages, { signal }) : { links: [], linkErrors: 0 };
  linksDone();
  if (signal.aborted) return;
  res.json({ pages: pages.map(page => {
    const { content, timeline, ...summary } = asPage(page);
    return summary;
  }), links, linkErrors, dateField: range.field });
}));

app.get('/api/graph/ranked-hubs', brainRoute(async (req, res, { call }) => {
  const { type } = req.query;
  if (type !== undefined && (typeof type !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(type))) {
    return res.status(400).json({ error: 'Invalid hub type.' });
  }
  try { res.json(await rankHubs(call, type)); }
  catch { res.status(502).json({ error: 'GBrain ranked hubs or coverage are unavailable.' }); }
}));

app.get(['/api/page/connections', '/api/page/connections/stream'], brainRoute(async (req, res, { call }) => {
  const { slug, sourceId, depth = '1', direction = 'both', mode = 'connected', linkType } = req.query;
  const streaming = req.path.endsWith('/stream');
  const levels = mode === 'descendants' || depth === 'all' ? Infinity : typeof depth === 'string' ? Number(depth) : NaN;
  const invalidDepth = mode === 'connected' && depth !== 'all' &&
    (typeof depth !== 'string' || !/^\d+$/.test(depth) || !Number.isSafeInteger(levels) || levels < 1);
  const invalidScope = !validGraphSlug(slug) || !validSource(sourceId) ||
    !['incoming', 'outgoing', 'both'].includes(direction) || !['connected', 'descendants'].includes(mode) ||
    (linkType !== undefined && (typeof linkType !== 'string' || linkType.length > 128));
  const streamHeaders = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform' };
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  if (invalidDepth || invalidScope) {
    const error = invalidScope ? 'Invalid traversal scope.' : 'Connection depth must be a positive whole number or "all".';
    if (streaming) return res.set(streamHeaders).end(frame('failed', { error }));
    return res.status(400).json({ error });
  }
  const controller = new AbortController();
  res.once('close', () => { if (!res.writableFinished) controller.abort(); });
  const deadline = AbortSignal.timeout(10 * 60_000);
  const signal = AbortSignal.any([controller.signal, deadline]);
  const send = (event, data) => {
    if (!controller.signal.aborted) res.write(frame(event, data));
  };
  let heartbeat;
  if (streaming) {
    res.set(streamHeaders);
    res.flushHeaders();
    send('progress', null);
    heartbeat = setInterval(() => send('progress', null), 10_000).unref();
  }
  try {
    const result = await traverse(call, { slug, source_id: sourceId }, {
      depth: levels, direction, linkType,
      descendants: mode === 'descendants', signal, onBatch: streaming ? nodes => send('batch', { nodes }) : undefined,
    });
    if (streaming) send('done', { count: result.nodes.length });
    else if (!controller.signal.aborted) res.json(result);
  } catch (cause) {
    const timedOut = deadline.aborted || /timed?\s*out|timeout/i.test(cause?.message ?? '');
    const error = timedOut ? 'GBrain took too long to finish loading connections.' : 'The traversal could not be completed for this scope.';
    if (streaming) send('failed', { error });
    else if (!controller.signal.aborted) res.status(timedOut ? 504 : 502).json({ error });
  } finally {
    clearInterval(heartbeat);
    controller.abort();
    if (streaming && !res.destroyed) res.end();
  }
}));

app.get('/api/page', brainRoute(async (req, res, { call, mode }) => {
  const { slug, sourceId } = req.query;
  if (typeof slug !== 'string' || !slug || slug.length > 300) return res.status(400).json({ error: 'Invalid slug' });
  if (sourceId !== undefined && (!validSource(sourceId) || !validGraphSlug(slug))) return res.status(400).json({ error: 'Invalid page identity' });
  const target = sourceId === undefined ? { slug } : { slug, source_id: sourceId };
  const [page, outgoing, incoming] = await Promise.all([
    call('get_page', target), call('get_links', target), call('get_backlinks', target),
  ]);
  if (!page || page.error === 'page_not_found') return res.status(404).json({ error: 'Page not found' });
  if (page.error) throw new Error('GBrain refused the page lookup');
  if (sourceId !== undefined && !exactPage(page, slug, sourceId)) return res.status(404).json({ error: 'Page not found in this source' });
  const revision = mode === 'http' && page.slug === slug && !page.resolved_slug && page.source_id ? page.revision : null;
  res.json({ page: asPage(page), revision, outgoing: outgoing.map(asLink), incoming: incoming.map(asLink) });
}));

app.get('/api/operations/malformed-pages', brainRoute(async (_req, res, { call }) => {
  res.json(await malformedReport(call));
}));

const markdownRead = { include_content: true, content_only: true, body: 'full' };
const validRevision = value => typeof value === 'string' && value.length > 0 && value.length <= 256;

app.get('/api/trash', brainRoute(async (req, res, { call, mode }) => {
  const raw = req.query.offset ?? '0';
  if (typeof raw !== 'string' || !/^\d{1,8}$/.test(raw)) return res.status(400).json({ error: 'Invalid Trash offset' });
  res.json({ ...await listTrash(call, Number(raw)), canRestore: mode === 'http' });
}));

app.get('/api/page/history', brainRoute(async (req, res, { call, mode }) => {
  if (mode !== 'http') return res.status(403).json({ error: 'Version History requires the HTTP transport.' });
  const { slug, sourceId } = req.query;
  if (!validSlug(slug) || !validSource(sourceId)) return res.status(400).json({ error: 'Invalid page identity' });
  const before = await call('get_page', { slug, source_id: sourceId });
  if (!exactPage(before, slug, sourceId)) return res.status(404).json({ error: 'Page not found' });
  res.json(await pageHistory(call, before));
}));

app.get('/api/page/markdown', brainRoute(async (req, res, { call, mode }) => {
  const { slug, sourceId, revision } = req.query;
  if (mode !== 'http') return res.status(403).json({ error: 'Editing requires the HTTP transport.' });
  if (!validSlug(slug) || !validSource(sourceId) || !validRevision(revision)) return res.status(400).json({ error: 'Invalid page identity or revision' });
  const page = await call('get_page', { slug, source_id: sourceId, ...markdownRead });
  if (!editableMarkdown(page, slug, sourceId) || page.revision !== revision) {
    return res.status(409).json({ error: 'The exact editable Markdown is unavailable or the page changed.' });
  }
  res.json({ content: page.content });
}));

function requireLocalWrite(req, res, next) {
  const host = req.get('host');
  const site = req.get('sec-fetch-site');
  if (!/^(127\.0\.0\.1|localhost):\d{1,5}$/.test(host ?? '') || req.get('origin') !== `http://${host}` || (site && site !== 'same-origin')) {
    return res.status(403).json({ error: 'Write operations require the local Atlas origin' });
  }
  if (!req.is('application/json')) return res.status(415).json({ error: 'Expected JSON' });
  next();
}

let atomDrain;
let stalePageRepair;
let http;
let discovery;

app.get('/api/settings/transport', (_req, res) => res.json(settings.transport()));
app.get('/api/settings/model', route(async (_req, res) => res.json(await settings.modelSettings())));

const readSetting = express.json({ limit: '1kb', inflate: false });
function settingValue(req, key) {
  const body = req.body;
  return body && Object.keys(body).length === 1 && Object.hasOwn(body, key) ? body[key] : undefined;
}

app.put('/api/settings/transport', requireLocalWrite, readSetting, route(async (req, res) => {
  const before = settings.transport().transport;
  const { status, body } = await settings.switchTransport(settingValue(req, 'transport'));
  if (status === 200 && body.transport !== before) discovery.invalidate();
  res.status(status).json(body);
}), operationError('Invalid transport request'));

app.put('/api/settings/model', requireLocalWrite, readSetting, httpWrite(async (req, res) => {
  const { status, body } = await settings.saveModel(settingValue(req, 'model'));
  res.status(status).json(body);
}), operationError('Invalid model request'));

app.get('/api/project-discovery', (req, res) => {
  const offset = req.query.offset ?? '0';
  if (typeof offset !== 'string' || !/^\d{1,5}$/.test(offset)) return res.status(400).json({ error: 'Invalid candidate offset.' });
  const result = discovery.status(Number(offset));
  if (!result) return res.status(404).json({ error: 'No active discovery collection.' });
  res.json(result);
});

app.post('/api/project-discovery', requireLocalWrite, readSetting, httpWrite(async (req, res) => {
  const auto = settingValue(req, 'auto');
  if (typeof auto !== 'boolean') return res.status(400).json({ error: 'Choose review or automatic linking.' });
  const work = discovery.start(http.call, auto);
  if (!work) return res.status(409).json({ error: 'A discovery scan or link review is already running.' });
  res.status(202).json(discovery.status(0));
  await work;
}), operationError('Invalid discovery request'));

app.post('/api/project-discovery/link', requireLocalWrite, readSetting, httpWrite(async (req, res) => {
  const id = settingValue(req, 'id');
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return res.status(400).json({ error: 'Invalid candidate ID.' });
  const { status, body } = await discovery.review(http.call, id);
  res.status(status).json(body);
}), operationError('Invalid candidate request'));

const readOperationBody = express.text({ type: 'application/json', limit: '1kb', inflate: false });
function requireEmptyObject(req, res, next) {
  if (typeof req.body !== 'string' || !/^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/.test(req.body)) {
    return res.status(400).json({ error: 'Expected an empty JSON object' });
  }
  next();
}

app.get('/api/operations/atom-drain/backlog', brainRoute(async (req, res, { atomBacklog }) => {
  res.set('Cache-Control', 'no-store').json({ backlog: await atomBacklog({ fresh: req.query.fresh === '1' }) });
}));

app.get('/api/operations/atom-drain', route(async (_req, res) => {
  const useHttp = settings.transport().transport === 'http';
  const status = useHttp ? await atomDrain.status() : { job: null, repairLock: 'unavailable' };
  atlasPerformance.queueStatus(useHttp ? status.repairLock : 'read-only');
  const auto = atomDrain.autoStatus();
  res.json({ ...status, auto: { ...auto, available: useHttp && auto.available } });
}));
app.post('/api/operations/atom-drain', requireLocalWrite, readOperationBody, requireEmptyObject, httpWrite(async (_req, res) => {
  const { status, body } = await atomDrain();
  settings.invalidateHealth();
  res.status(status).json(body);
}), operationError('Invalid atom extraction request'));

app.post('/api/operations/atom-drain/auto', requireLocalWrite, readOperationBody, httpWrite((req, res) => {
  const match = typeof req.body === 'string' &&
    /^[ \t\r\n]*\{[ \t\r\n]*"enabled"[ \t\r\n]*:[ \t\r\n]*(true|false)[ \t\r\n]*\}[ \t\r\n]*$/.exec(req.body);
  if (!match) return res.status(400).json({ error: 'Expected one boolean enabled setting' });
  const enabled = match[1] === 'true';
  if (enabled && settings.modelBusy) return res.status(409).json({ error: 'Wait for the model save to finish.' });
  const { status, body } = atomDrain.setAuto(enabled);
  res.status(status).json(body);
}), operationError('Invalid automatic extraction request'));

app.get('/api/operations/stale-page-repair', (_req, res) => res.json(settings.transport().transport === 'http' ? stalePageRepair.status() : { configured: false, attempt: 0, phase: 'idle' }));
app.post('/api/operations/stale-page-repair', requireLocalWrite, readOperationBody, requireEmptyObject, httpWrite(async (_req, res) => {
  if (atomDrain.autoStatus().enabled) {
    return res.status(409).json({ error: 'Turn off automatic extraction before requesting repair.' });
  }
  const { status, body } = await stalePageRepair.start();
  res.status(status).json(body);
}), operationError('Invalid page repair request'));

function operationError(message) {
  return (error, _req, res, _next) => {
    if (res.destroyed) return;
    if (error.status === 413) return res.status(413).json({ error: 'Request too large' });
    if (error.status === 415) return res.status(415).json({ error: 'Unsupported request encoding' });
    res.status(400).json({ error: message });
  };
}

app.put('/api/page/markdown', requireLocalWrite, express.json({ limit: '1536kb', inflate: false }), httpWrite(async (req, res) => {
  const { slug, sourceId, revision, content } = req.body ?? {};
  if (!validSlug(slug) || !validSource(sourceId) || !validRevision(revision) ||
      typeof content !== 'string' || Buffer.byteLength(content) > 256 * 1024 || !/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(content)) {
    return res.status(400).json({ error: 'Expected complete Markdown with frontmatter and an exact page revision.' });
  }
  const { call } = http;
  const target = { slug, source_id: sourceId };
  const before = await call('get_page', { ...target, ...markdownRead });
  if (!editableMarkdown(before, slug, sourceId) || before.revision !== revision) {
    return res.status(409).json({ error: 'The exact editable Markdown is unavailable or the page changed.' });
  }
  if (before.content === content) return res.sendStatus(204);
  const receipt = await call('edit_page', { ...target, edits: [markdownChange(before.content, content)],
    expected_revision: revision, refuse_lowering: true, request_id: randomUUID() });
  const committedRevision = receipt?.revision ?? receipt?.outcome?.revision;
  if (receipt?.error || typeof committedRevision !== 'string') throw new Error('GBrain write not confirmed');
  const after = await call('get_page', { ...target, ...markdownRead });
  if (!editableMarkdown(after, slug, sourceId) || after.revision !== committedRevision || after.content !== content) throw new Error('GBrain edit could not be verified');
  settings.invalidateHealth();
  res.sendStatus(204);
}), operationError('Invalid page edit request'));

app.post('/api/trash/restore', requireLocalWrite, express.json({ limit: '4kb', inflate: false }), httpWrite(async (req, res) => {
  const { slug, sourceId, deletedAt } = req.body ?? {};
  if (!validSlug(slug) || !validSource(sourceId) || typeof deletedAt !== 'string' || deletedAt.length > 50 || !Number.isFinite(Date.parse(deletedAt))) {
    return res.status(400).json({ error: 'Invalid deleted page identity' });
  }
  const { call } = http;
  const target = { slug, source_id: sourceId };
  const before = await call('get_page', { ...target, include_deleted: true });
  if (!matchesPage(before, slug, sourceId) || before.deleted_at !== deletedAt || !validRevision(before.revision)) {
    return res.status(409).json({ error: 'The deleted page changed or is no longer available. Reload Trash.' });
  }
  const receipt = await call('restore_page', { slug, source_id: sourceId, expected_revision: before.revision, request_id: randomUUID() });
  const outcome = receipt?.outcome ?? receipt;
  const revision = receipt?.revision ?? outcome?.revision;
  if (receipt?.error || (!validRevision(revision) && outcome?.status !== 'restored')) throw new Error('Restore not confirmed');
  const after = await call('get_page', target);
  if (!exactPage(after, slug, sourceId) || !validRevision(after.revision) || after.revision === before.revision ||
      (revision !== undefined && after.revision !== revision) || (before.id != null && after.id !== before.id)) {
    throw new Error('Restore readback failed');
  }
  settings.invalidateHealth();
  res.sendStatus(204);
}));

app.delete('/api/page', requireLocalWrite, express.json({ limit: '4kb' }), httpWrite(async (req, res) => {
  const { call } = http;
  const { slug, sourceId, revision } = req.body ?? {};
  if (typeof slug !== 'string' || !slug || slug.length > 300 ||
    typeof sourceId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(sourceId) ||
    typeof revision !== 'string' || !revision || revision.length > 256) {
    return res.status(400).json({ error: 'Invalid page identity or revision' });
  }
  const target = { slug, source_id: sourceId };
  const matches = page => page?.slug === slug && page.source_id === sourceId && !page.resolved_slug;
  const before = await call('get_page', target);
  if (!before || before.error === 'page_not_found') return res.status(404).json({ error: 'Page not found' });
  if (before.error) throw new Error('GBrain refused the pre-deletion read');
  if (!matches(before) || before.revision !== revision) return res.status(409).json({ error: 'The page changed. Reopen it before deleting.' });
  const receipt = await call('delete_page', { ...target, expected_revision: revision, purge: false, request_id: randomUUID() });
  if (receipt?.error) throw new Error('GBrain refused the deletion');
  const after = await call('get_page', { ...target, include_deleted: true });
  if (!matches(after) || !after.deleted_at) throw new Error('GBrain deletion could not be verified');
  settings.invalidateHealth();
  res.sendStatus(204);
}));

app.get(['/api/graph/links', '/api/graph/stream'], graphRoute(async (req, res, call, signal) => {
  const includePages = req.path === '/api/graph/stream';
  const type = req.query.type;
  if (type !== undefined && (typeof type !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(type))) return res.status(400).json({ error: 'Invalid type' });
  const range = parseDateRange(req.query.start, req.query.end, req.query.dateField);
  if (!range) return res.status(400).json({ error: 'Invalid date range or date field' });
  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  try {
    const pagesDone = atlasPerformance.stage('pages');
    const pages = await loadAllPages(call, type, { signal, range, onBatch: includePages ? batch => {
      send('pages', { pages: batch.map(page => {
        const { content, timeline, ...summary } = asPage(page);
        return summary;
      }) });
    } : undefined });
    pagesDone();
    if (includePages) send('pages-done', { dateField: range.field });
    const linksDone = atlasPerformance.stage('links');
    await loadAllLinks(call, pages, { signal, onBatch: batch => send('batch', batch) });
    linksDone();
    if (!signal.aborted) send('done', null);
  } catch (error) {
    if (signal.aborted) return;
    console.error('Graph stream failed:', error);
    send('failed', null);
  }
  if (!signal.aborted) res.end();
}));

app.get('/api/search', brainRoute(async (req, res, { call }) => {
  const query = req.query.q;
  if (typeof query !== 'string' || !query.trim() || query.length > 200) return res.status(400).json({ error: 'Invalid search query' });
  const results = await call('search', { query: query.trim(), limit: 50, snippet_chars: 180 });
  if (!Array.isArray(results)) throw new Error('Invalid GBrain search response');
  res.json({ results });
}));

const root = dirname(fileURLToPath(import.meta.url));
const browser = join(root, '..', 'dist', 'gbrain-atlas', 'browser');
app.use(express.static(browser, { index: false }));
app.get('/{*path}', (_req, res) => res.sendFile(join(browser, 'index.html')));
app.use((error, _req, res, _next) => {
  if (res.destroyed) return;
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large' });
  console.error('API error:', error);
  res.status(502).json({ error: 'GBrain request failed. Check that the local GBrain MCP service is available.' });
});

export function startAtlas({ trustedOperationsMcpUrl = defaultMcpUrl, stdio, graphStdio, executeModel } = {}) {
  graph = createGraphStdioPool(graphStdio);
  discovery = createProjectDiscovery();
  const url = configuredMcpUrl();
  const trustedMcp = /^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/.test(trustedOperationsMcpUrl) &&
    url === trustedOperationsMcpUrl;
  const interlock = createDrainInterlock();
  const autoDrainEnabled = () => atomDrain.autoStatus().enabled;
  http = createGBrainClient({ url, trustedMcpUrl: trustedMcp ? trustedOperationsMcpUrl : undefined });
  settings = createSettings({
    http, budget: process.env.ATLAS_DRAIN_DAILY_USD,
    maintenanceBusy: () => Boolean(interlock.owner), autoDrainEnabled,
    stdio, executeModel, trustedMcp,
  });
  atomDrain = createAtomDrain(http.call, {
    cli: process.env.ATLAS_GBRAIN_CLI,
    sourceId: process.env.ATLAS_DRAIN_SOURCE_ID,
    links: createLinkExtraction(process.env.ATLAS_GBRAIN_CLI, process.env.ATLAS_DRAIN_SOURCE_ID),
    budget: process.env.ATLAS_DRAIN_DAILY_USD,
    trustedMcp, interlock, invalidateHealth: settings.invalidateHealth,
  });
  stalePageRepair = createStalePageRepair(http.call, {
    cli: process.env.ATLAS_HERMES_CLI,
    home: process.env.ATLAS_HERMES_HOME,
    trustedMcp, interlock,
    invalidateHealth: settings.invalidateHealth,
  });
  const host = '127.0.0.1';
  const port = Number(process.env.PORT || 4318);
  const server = app.listen(port, host, () => console.log(`GBrain Atlas: http://${host}:${server.address().port}`));
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.close();
    Promise.allSettled([graph.close(), atomDrain.stop(), stalePageRepair.stop()]).then(settings.close).finally(() => process.exit(0));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startAtlas();
