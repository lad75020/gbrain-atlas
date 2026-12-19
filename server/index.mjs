import { atlasTailnetOrigin, attachWebSocket, createTopics } from './websocket.mjs';
import { createJobCancellation, readJobManager } from './job-manager.mjs';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { createGBrainClient, asPage, asLink, configuredMcpUrl, defaultMcpUrl } from './gbrain.mjs';
import { loadAllPages, loadAllLinks, parseDateRange } from './graph.mjs';
import { activityRange } from './activity.mjs';
import { createActivityHistory } from './activity-history.mjs';
import { createGraphStdioPool } from './graph-stdio.mjs';
import { createSettings, settingsPath } from './settings.mjs';
import { createAtomDrain } from './atom-drain.mjs';
import { createDrainInterlock } from './drain-health.mjs';
import { createStalePageRepair } from './stale-page-repair.mjs';
import { atlasPerformance } from './performance.mjs';
import { createLinkExtraction } from './link-extraction.mjs';
import { editableMarkdown, exactPage, malformedReport, markdownChange, validSlug, validSource } from './malformed-pages.mjs';
import { addTrashLinkCounts, listTrash, localTrashLinkCounts, localTrashReview, matchesPage, pageHistory } from './page-recovery.mjs';
import { deletionPlan, deleteExclusivePages, localDeletionRead, softDeletePage } from './page-deletion.mjs';

import { rankHubs, traverse, validGraphSlug } from './connections.mjs';
import { createConnectionRemover, localConnectionStorage, sourceBoundConnectionClient } from './connection-removal.mjs';
import { createProjectDiscovery } from './project-discovery.mjs';
import { scanLiteral, semanticSearch } from './search.mjs';
import { createContradictionCheck, listProjectChecks } from './contradiction-check.mjs';
import { createBatchStore, readBatchFindings } from './contradiction-batch.mjs';
import { evidenceReview } from './evidence-review.mjs';
import { createOrphanLinker, listOrphans, readOrphanLinkTypes, searchOrphanTargets, validLinkSearch } from './orphans.mjs';
import { createAuthoring, extractionReview, inspectPage, learnedReview, pageBaseline } from './authoring.mjs';

const app = express();
app.disable('x-powered-by');
const atlasHost = /^(?:127\.0\.0\.1|localhost|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.tail4d2ab4\.ts\.net)(?::(\d{1,5}))?$/i;
app.use((req, res, next) => {
  const hosts = req.headersDistinct.host;
  const match = hosts?.length === 1 && atlasHost.exec(hosts[0]);
  if (!match || (match[1] !== undefined && (+match[1] < 1 || +match[1] > 65535))) {
    return res.status(403).json({ error: 'Invalid Atlas Host' });
  }
  next();
});
app.use(atlasPerformance.middleware.bind(atlasPerformance));
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  const port = req.socket.localPort;
  res.set('Content-Security-Policy', `default-src 'self'; connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port} ${atlasTailnetOrigin.replace(/^https:/, 'wss:')}; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`);
  next();
});

function route(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
}

const operations = new Map();
function operation(name, method, path, options, handler, onError) {
  if (typeof options === 'function') {
    handler = options;
    options = {};
  }
  operations.set(name, { method: method.toUpperCase(), path, handler, onError, ...options });
  app[method](path, ...(options.middleware ?? []), handler, ...(onError ? [onError] : []));
}

let topics;
const changed = (...names) => topics?.invalidate(...names);
const invalidateHealth = () => {
  settings.invalidateHealth();
  changed('health', 'backlog');
};

let settings, graph, readActivity;
const graphMutationInstance = randomUUID();
let graphMutationRevision = 0;
const graphMutated = () => {
  graphMutationRevision++;
  changed('graph-mutations');
};
const graphRoute = fn => route(async (req, res) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    await fn(req, res, graph.call, AbortSignal.any([controller.signal, graph.signal, ...(req.signal ? [req.signal] : [])]));
  } finally {
    res.off('close', abort);
    abort();
  }
});
const brainRoute = fn => route((req, res) => settings.readBrain(brain => {
  if (!req.signal) return fn(req, res, brain);
  return fn(req, res, { ...brain, call: (name, args, options) =>
    brain.call(name, args, { rejectIncomplete: Boolean(options?.signal), ...options, signal: options?.signal
      ? AbortSignal.any([req.signal, options.signal]) : req.signal }) });
}));
const httpWrite = fn => route((req, res) => settings.writeHttp(
  () => fn(req, res),
  (status, error) => res.status(status).json({ error }),
));

operation('health', 'get', '/api/health', brainRoute(async (_req, res, { call }) => {
  const stats = await call('get_stats');
  res.json({ connected: true, stats });
}));

operation('graph-mutations.read', 'get', '/api/graph/mutations', (_req, res) => {
  res.json({ instance: graphMutationInstance, revision: graphMutationRevision });
});

operation('operations.health', 'get', '/api/health/operations', brainRoute(async (_req, res, { health }) => {
  res.json(await health());
}));

operation('pages.activity', 'get', '/api/pages/activity', graphRoute(async (req, res, call, signal) => {
  const range = activityRange(req.query.start, req.query.end, req.query.dateField);
  if (!range) return res.status(400).json({ error: 'Choose a valid date range of up to 366 days.' });
  res.json(await readActivity(call, range, signal));
}));

operation('pages.activity.stream', 'get', '/api/pages/activity/stream', graphRoute(async (req, res, call, signal) => {
  const range = activityRange(req.query.start, req.query.end, req.query.dateField);
  if (!range) return res.status(400).json({ error: 'Choose a valid date range of up to 366 days.' });
  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
  res.flushHeaders();
  const send = res.event ?? ((event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  try {
    await readActivity(call, range, signal, data => send('days', data));
    if (!signal.aborted) send('done', null);
  } catch (error) {
    if (signal.aborted) return;
    console.error('Activity stream failed:', error);
    if (res.event) return res.status(502).json({ error: 'Activity stream ended unexpectedly' });
    send('failed', null);
  }
  if (!signal.aborted) res.end();
}));

operation('graph.read', 'get', '/api/graph', graphRoute(async (req, res, call, signal) => {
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

operation('graph.hubs', 'get', '/api/graph/ranked-hubs', brainRoute(async (req, res, { call }) => {
  const { type } = req.query;
  if (type !== undefined && (typeof type !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(type))) {
    return res.status(400).json({ error: 'Invalid hub type.' });
  }
  try { res.json(await rankHubs(call, type)); }
  catch { res.status(502).json({ error: 'GBrain ranked hubs or coverage are unavailable.' }); }
}));

const connections = brainRoute(async (req, res, { call, mode: transport }) => {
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
    if (streaming) {
      if (res.event) return res.status(400).json({ error });
      return res.set(streamHeaders).end(frame('failed', { error }));
    }
    return res.status(400).json({ error });
  }
  const controller = new AbortController();
  res.once('close', () => { if (!res.writableFinished) controller.abort(); });
  const deadline = AbortSignal.timeout(10 * 60_000);
  const signal = AbortSignal.any([controller.signal, deadline]);
  const emit = res.event ?? ((event, data) => res.write(frame(event, data)));
  const send = (event, data) => {
    if (!controller.signal.aborted) emit(event, data);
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
      depth: levels, direction, linkType, removal: transport === 'http' && trustedAuthoring && Boolean(deletionRead && connectionStorage),
      descendants: mode === 'descendants', signal, onBatch: streaming ? nodes => send('batch', { nodes }) : undefined,
    });
    if (streaming) send('done', { count: result.nodes.length });
    else if (!controller.signal.aborted) res.json(result);
  } catch (cause) {
    const timedOut = deadline.aborted || /timed?\s*out|timeout/i.test(cause?.message ?? '');
    const error = timedOut ? 'GBrain took too long to finish loading connections.' : 'The traversal could not be completed for this scope.';
    if (streaming && res.event) res.status(timedOut ? 504 : 502).json({ error });
    else if (streaming) send('failed', { error });
    else if (!controller.signal.aborted) res.status(timedOut ? 504 : 502).json({ error });
  } finally {
    clearInterval(heartbeat);
    controller.abort();
    if (streaming && !res.destroyed) res.end();
  }
});
operation('page.connections', 'get', '/api/page/connections', connections);
operation('page.connections.stream', 'get', '/api/page/connections/stream', connections);

operation('page.detail', 'get', '/api/page', brainRoute(async (req, res, { call, mode }) => {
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

operation('operations.malformed', 'get', '/api/operations/malformed-pages', brainRoute(async (_req, res, { call }) => {
  res.json(await malformedReport(call));
}));

const markdownRead = { include_content: true, content_only: true, body: 'full' };
const validRevision = value => typeof value === 'string' && value.length > 0 && value.length <= 256;

let trashLinkCounts;
let trashReview, trashReviewRunning = false;
operation('trash.review', 'get', '/api/trash/review', brainRoute(async (req, res, { mode }) => {
  if (req.headers?.['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: 'Trash review requires a local request.' });
  if (mode !== 'http' || !trashReview) return res.status(403).json({ error: 'Trash review requires the owner-local PostgreSQL connection.' });
  if (trashReviewRunning) return res.status(409).json({ error: 'A Trash review is already running.' });
  trashReviewRunning = true;
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  const signal = req.signal ? AbortSignal.any([req.signal, controller.signal]) : controller.signal;
  try {
    const result = await trashReview(signal);
    res.set('Cache-Control', 'no-store').json(result);
  } catch {
    if (!signal.aborted) res.status(503).json({ error: 'Trash review could not finish.' });
  } finally {
    res.off('close', abort);
    trashReviewRunning = false;
  }
}));
operation('trash.list', 'get', '/api/trash', brainRoute(async (req, res, { call, mode }) => {
  const raw = req.query.offset ?? '0';
  if (typeof raw !== 'string' || !/^\d{1,8}$/.test(raw)) return res.status(400).json({ error: 'Invalid Trash offset' });
  const page = await listTrash(call, Number(raw), { signal: req.signal });
  if (mode === 'http') await addTrashLinkCounts(page.items, trashLinkCounts, req.signal);
  res.json({ ...page, canRestore: mode === 'http' });
}));

operation('trash.detail', 'get', '/api/trash/page', brainRoute(async (req, res, { call }) => {
  const { slug, sourceId, deletedAt } = req.query;
  if (!validSlug(slug) || !validSource(sourceId) || typeof deletedAt !== 'string' ||
      deletedAt.length > 50 || !Number.isFinite(Date.parse(deletedAt))) {
    return res.status(400).json({ error: 'Invalid deleted page identity' });
  }
  const page = await call('get_page', { slug, source_id: sourceId, include_deleted: true });
  if (page?.error && page.error !== 'page_not_found') throw new Error('GBrain refused the deleted page lookup');
  if (!matchesPage(page, slug, sourceId) || page.deleted_at !== deletedAt) {
    return res.status(404).json({ error: 'This deletion is no longer available. Reload Trash.' });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ page: asPage(page), deletedAt, revision: null, outgoing: [], incoming: [] });
}));

operation('page.history', 'get', '/api/page/history', brainRoute(async (req, res, { call, mode }) => {
  if (mode !== 'http') return res.status(403).json({ error: 'Version History requires the HTTP transport.' });
  const { slug, sourceId } = req.query;
  if (!validSlug(slug) || !validSource(sourceId)) return res.status(400).json({ error: 'Invalid page identity' });
  const before = await call('get_page', { slug, source_id: sourceId });
  if (!exactPage(before, slug, sourceId)) return res.status(404).json({ error: 'Page not found' });
  res.json(await pageHistory(call, before));
}));

operation('page.markdown', 'get', '/api/page/markdown', brainRoute(async (req, res, { call, mode }) => {
  const { slug, sourceId, revision } = req.query;
  if (mode !== 'http') return res.status(403).json({ error: 'Editing requires the HTTP transport.' });
  if (!validSlug(slug) || !validSource(sourceId) || !validRevision(revision)) return res.status(400).json({ error: 'Invalid page identity or revision' });
  const page = await call('get_page', { slug, source_id: sourceId, ...markdownRead });
  if (!editableMarkdown(page, slug, sourceId) || page.revision !== revision) {
    return res.status(409).json({ error: 'The exact editable Markdown is unavailable or the page changed.' });
  }
  res.json({ content: page.content });
}));

function requireAtlasOriginWrite(req, res, next) {
  if (req.get('host') !== new URL(atlasTailnetOrigin).host) return requireLocalWrite(req, res, next);
  const site = req.get('sec-fetch-site');
  if (req.get('origin') !== atlasTailnetOrigin || (site && site !== 'same-origin')) {
    return res.status(403).json({ error: 'This operation requires the same Atlas origin' });
  }
  if (!req.is('application/json')) return res.status(415).json({ error: 'Expected JSON' });
  next();
}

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
let authoring, trustedAuthoring, contradictionCheck;
let cancelJob;
let linkOrphan;
let removeConnection, connectionStorage;

const orphanRead = fn => route(async (req, res) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  const signal = req.signal ? AbortSignal.any([controller.signal, req.signal]) : controller.signal;
  try {
    await settings.readBrain(brain => fn(req, res, brain, signal));
  } finally {
    res.off('close', abort);
  }
});

operation('orphans.list', 'get', '/api/orphans', orphanRead(async (req, res, brain, signal) => {
  const writable = brain.mode === 'http' && trustedAuthoring;
  const [list, linkTypes] = await Promise.all([
    listOrphans(brain, signal, { includeExcluded: req.query.include_pseudo === 'true' }),
    writable ? readOrphanLinkTypes(brain.call, signal) : [],
  ]);
  if (!res.destroyed) res.json({ ...list, writable, linkTypes });
}));
operation('orphans.targets', 'get', '/api/orphans/targets', orphanRead(async (req, res, brain, signal) => {
  if (!validLinkSearch(req.query)) return res.status(400).json({ error: 'Use letters, numbers, slashes, dots, underscores or hyphens.' });
  const matches = await searchOrphanTargets(brain, req.query, signal);
  if (!res.destroyed) res.json(matches);
}));

// Keep this mutation on the HTTP route so it always runs the Atlas origin gate.
app.post('/api/orphans/link', requireAtlasOriginWrite, express.json({ limit: '2kb', inflate: false }), httpWrite(async (req, res) => {
  if (!trustedAuthoring) return res.status(403).json({ error: 'Adding orphan links requires trusted loopback GBrain HTTP.' });
  const { status, body } = await linkOrphan(req.body);
  if (status === 200 && body.state === 'linked') {
    invalidateHealth();
    graphMutated();
  }
  if (!res.destroyed) res.status(status).json(body);
}), operationError('Invalid orphan link request'));

app.delete('/api/page/connections', requireLocalWrite, express.json({ limit: '4kb', inflate: false }), httpWrite(async (req, res) => {
  if (!trustedAuthoring) return res.status(403).json({ error: 'Connection removal requires trusted loopback GBrain HTTP.' });
  const { status, body } = await removeConnection(req.body);
  if (body.state === 'removed') {
    invalidateHealth();
    graphMutated();
  } else if (body.state === 'unverified') invalidateHealth();
  if (!res.destroyed) res.status(status).json(body);
}), operationError('Invalid connection removal request'));

operation('jobs.read', 'get', '/api/jobs', brainRoute(async (req, res, { call, mode }) => {
  const signal = req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(3500)]) : AbortSignal.timeout(3500);
  res.json(await readJobManager(call, mode === 'http' && trustedAuthoring, signal));
}));
operation('jobs.cancel', 'post', '/api/jobs/cancel', {
  middleware: [requireLocalWrite, express.json({ limit: '1kb', inflate: false })], maxBody: 1024,
}, httpWrite(async (req, res) => {
  if (!trustedAuthoring) return res.status(403).json({ state: 'unavailable' });
  const { status, body } = await cancelJob(req.body);
  if (status === 200 || status === 502) changed('jobs', 'health', 'drain');
  res.status(status).json(body);
}), operationError('Invalid cancellation request'));

operation('authoring.inspector', 'get', '/api/authoring/inspector', route((req, res) =>
  settings.readBrain(async brain => res.json(await inspectPage(brain, req.query, req.signal)))));
operation('authoring.extraction', 'get', '/api/authoring/extraction', route((req, res) =>
  settings.readBrain(async brain => res.json(await extractionReview(brain, req.query, req.signal)))));

app.get('/api/authoring/contradiction-check', (_req, res) => {
  const status = contradictionCheck.status();
  res.json({ ...status, available: status.available && trustedAuthoring && settings.transport().transport === 'http' });
});
app.post('/api/authoring/contradiction-check', requireAtlasOriginWrite,
  express.json({ limit: '1kb', inflate: false }), httpWrite(async (req, res) => {
    if (!trustedAuthoring || settings.transport().transport !== 'http') {
      return res.status(403).json({ error: 'Contradiction checks require trusted loopback GBrain HTTP.' });
    }
    if (Object.keys(req.query).length || req.body?.confirmed !== true || Object.keys(req.body).length !== 1) {
      return res.status(400).json({ error: 'Confirm the fixed contradiction check.' });
    }
    const { status, body, done } = contradictionCheck.start();
    res.status(status).json(body);
    await done;
  }), operationError('Invalid contradiction check request'));

operation('authoring.evidence', 'get', '/api/authoring/evidence', route((req, res) =>
  settings.readBrain(async brain => {
    const query = req.query;
    if (query.mode === 'contradictions' && trustedAuthoring && brain.mode === 'http' && req.body === undefined &&
        Object.keys(query).every(key => ['mode', 'slug', 'severity', 'cursor'].includes(key))) {
      let batch;
      try { batch = contradictionCheck.batch(); }
      catch { return res.json({ state: 'unavailable', message: 'Atlas could not read its stored contradiction batch.' }); }
      if (batch) {
        const timeout = AbortSignal.timeout(30_000);
        const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
        return res.json(await readBatchFindings(batch, brain.call, query, signal));
      }
    }
    res.json(await evidenceReview(brain, query, req.signal, req.body));
  })));

const authoringBody = 1024 * 1024;
for (const [action, path] of Object.entries({
  baseline: 'baseline', capture: 'capture', create: 'create', replace: 'replace', append: 'append',
  batchPreview: 'batch-preview', batchCommit: 'batch-commit', receipt: 'receipt',
  learned: 'learned', keep: 'keep', undo: 'undo',
})) {
  operation(`authoring.${action}`, 'post', `/api/authoring/${path}`, {
    middleware: [requireLocalWrite, express.json({ limit: authoringBody, inflate: false })], maxBody: authoringBody,
  }, httpWrite(async (req, res) => {
    if (!trustedAuthoring) return res.status(403).json({ error: 'Authoring and learning decisions require Atlas’s trusted loopback GBrain HTTP endpoint.' });
    if (!req.body || Array.isArray(req.body) || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Expected a JSON object' });
    }
    const result = action === 'baseline' ? await pageBaseline(http, req.body, req.signal)
      : action === 'learned' ? await learnedReview(http, req.body)
      : await authoring.mutate(action, req.body, req.signal);
    if (['committed', 'partial'].includes(result.state)) {
      invalidateHealth();
      graphMutated();
    } else if (['pending', 'kept', 'undone', 'answered'].includes(result.state)) invalidateHealth();
    res.json(result);
  }), operationError('Invalid authoring request'));
}

operation('settings.transport', 'get', '/api/settings/transport', (_req, res) => res.json(settings.transport()));
operation('settings.model', 'get', '/api/settings/model', route(async (_req, res) => res.json(await settings.modelSettings())));

const readSetting = express.json({ limit: '1kb', inflate: false });
function settingValue(req, key) {
  const body = req.body;
  return body && Object.keys(body).length === 1 && Object.hasOwn(body, key) ? body[key] : undefined;
}

operation('settings.transport.save', 'put', '/api/settings/transport', { middleware: [requireLocalWrite, readSetting], maxBody: 1024 }, route(async (req, res) => {
  const before = settings.transport().transport;
  const { status, body } = await settings.switchTransport(settingValue(req, 'transport'));
  if (status === 200 && body.transport !== before) {
    discovery.invalidate();
    changed('health', 'backlog', 'drain', 'repair', 'jobs');
  }
  res.status(status).json(body);
}), operationError('Invalid transport request'));

operation('settings.model.save', 'put', '/api/settings/model', { middleware: [requireLocalWrite, readSetting], maxBody: 1024 }, httpWrite(async (req, res) => {
  const { status, body } = await settings.saveModel(settingValue(req, 'model'));
  res.status(status).json(body);
}), operationError('Invalid model request'));

operation('discovery.read', 'get', '/api/project-discovery', (req, res) => {
  const offset = req.query.offset ?? '0';
  if (typeof offset !== 'string' || !/^\d{1,5}$/.test(offset)) return res.status(400).json({ error: 'Invalid candidate offset.' });
  const result = discovery.status(Number(offset));
  if (!result) return res.status(404).json({ error: 'No active discovery collection.' });
  res.json(result);
});

operation('discovery.start', 'post', '/api/project-discovery', { middleware: [requireLocalWrite, readSetting], maxBody: 1024 }, httpWrite(async (req, res) => {
  const auto = settingValue(req, 'auto');
  if (typeof auto !== 'boolean') return res.status(400).json({ error: 'Choose review or automatic linking.' });
  const work = discovery.start(http.call, auto);
  if (!work) return res.status(409).json({ error: 'A discovery scan or link review is already running.' });
  res.status(202).json(discovery.status(0));
  await work;
}), operationError('Invalid discovery request'));

operation('discovery.link', 'post', '/api/project-discovery/link', { middleware: [requireLocalWrite, readSetting], maxBody: 1024 }, httpWrite(async (req, res) => {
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

operation('operations.backlog', 'get', '/api/operations/atom-drain/backlog', brainRoute(async (req, res, { atomBacklog }) => {
  res.set('Cache-Control', 'no-store').json({ backlog: await atomBacklog({ fresh: req.query.fresh === '1' }) });
}));

operation('operations.drain', 'get', '/api/operations/atom-drain', route(async (_req, res) => {
  const useHttp = settings.transport().transport === 'http';
  const status = useHttp ? await atomDrain.status() : { job: null, repairLock: 'unavailable' };
  atlasPerformance.queueStatus(useHttp ? status.repairLock : 'read-only');
  const auto = atomDrain.autoStatus();
  res.json({ ...status, auto: { ...auto, available: useHttp && auto.available } });
}));
operation('operations.drain.start', 'post', '/api/operations/atom-drain', { middleware: [requireLocalWrite, readOperationBody, requireEmptyObject], maxBody: 1024, textBody: true, emptyBody: true }, httpWrite(async (_req, res) => {
  const { status, body } = await atomDrain();
  invalidateHealth();
  res.status(status).json(body);
}), operationError('Invalid atom extraction request'));

operation('operations.drain.auto', 'post', '/api/operations/atom-drain/auto', { middleware: [requireLocalWrite, readOperationBody], maxBody: 1024, textBody: true }, httpWrite((req, res) => {
  const match = typeof req.body === 'string' &&
    /^[ \t\r\n]*\{[ \t\r\n]*"enabled"[ \t\r\n]*:[ \t\r\n]*(true|false)[ \t\r\n]*\}[ \t\r\n]*$/.exec(req.body);
  if (!match) return res.status(400).json({ error: 'Expected one boolean enabled setting' });
  const enabled = match[1] === 'true';
  if (enabled && settings.modelBusy) return res.status(409).json({ error: 'Wait for the model save to finish.' });
  const { status, body } = atomDrain.setAuto(enabled);
  res.status(status).json(body);
}), operationError('Invalid automatic extraction request'));

operation('operations.repair', 'get', '/api/operations/stale-page-repair', (_req, res) => res.json(settings.transport().transport === 'http' ? stalePageRepair.status() : { configured: false, attempt: 0, phase: 'idle' }));
operation('operations.repair.start', 'post', '/api/operations/stale-page-repair', { middleware: [requireLocalWrite, readOperationBody, requireEmptyObject], maxBody: 1024, textBody: true, emptyBody: true }, httpWrite(async (_req, res) => {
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

operation('page.markdown.save', 'put', '/api/page/markdown', { middleware: [requireLocalWrite, express.json({ limit: '1536kb', inflate: false })], maxBody: 1572864 }, httpWrite(async (req, res) => {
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
  invalidateHealth();
  graphMutated();
  res.sendStatus(204);
}), operationError('Invalid page edit request'));

operation('trash.restore', 'post', '/api/trash/restore', { middleware: [requireLocalWrite, express.json({ limit: '4kb', inflate: false })], maxBody: 4096 }, httpWrite(async (req, res) => {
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
  invalidateHealth();
  graphMutated();
  res.sendStatus(204);
}));

let deletionRead;
let deletionInProgress = false;
const validDelete = (slug, sourceId, revision) => typeof slug === 'string' && !!slug && slug.length <= 300 &&
  validSource(sourceId) && validRevision(revision);

operation('page.delete.preview', 'get', '/api/page/delete-preview', httpWrite(async (req, res) => {
  const { slug, sourceId, revision } = req.query;
  if (!validDelete(slug, sourceId, revision)) return res.status(400).json({ error: 'Invalid page identity or revision' });
  if (!deletionRead) return res.status(503).json({ error: 'Complete link verification is unavailable.' });
  try {
    const { children, confirmation } = await deletionPlan(http.call, deletionRead, { slug, source_id: sourceId }, revision, AbortSignal.timeout(85_000));
    res.json({ confirmation, children: children.map(({ slug, source_id, title, depth }) => ({ slug, source_id, title, depth })) });
  } catch {
    res.status(409).json({ error: 'Could not verify which pages are linked only to this page.' });
  }
}));

operation('page.delete', 'delete', '/api/page', { middleware: [requireLocalWrite, express.json({ limit: '4kb' })], maxBody: 4096 }, httpWrite(async (req, res) => {
  const { call } = http;
  const { slug, sourceId, revision, confirmation } = req.body ?? {};
  if (!validDelete(slug, sourceId, revision) || (confirmation !== undefined &&
    (typeof confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(confirmation)))) {
    return res.status(400).json({ error: 'Invalid page identity or revision' });
  }
  if (deletionInProgress) return res.status(409).json({ error: 'A page deletion is already running.' });
  deletionInProgress = true;
  try {
    const target = { slug, source_id: sourceId };
    if (confirmation !== undefined) {
      if (!deletionRead) return res.status(503).json({ error: 'Complete link verification is unavailable.' });
      let result;
      try { result = await deleteExclusivePages(call, deletionRead, target, revision, confirmation, AbortSignal.timeout(270_000)); }
      catch { return res.status(409).json({ error: 'The page or its links changed or could not be verified. Open the delete preview again.' }); }
      if (!result) return res.status(409).json({ error: 'The linked pages changed. Open the delete preview again.' });
      if (result.state === 'deleted' || result.deleted?.length) {
        invalidateHealth();
        graphMutated();
      }
      return res.json(result);
    }
    const matches = page => page?.slug === slug && page.source_id === sourceId && !page.resolved_slug;
    const before = await call('get_page', target);
    if (!before || before.error === 'page_not_found') return res.status(404).json({ error: 'Page not found' });
    if (before.error) throw new Error('GBrain refused the pre-deletion read');
    if (!matches(before) || before.revision !== revision) return res.status(409).json({ error: 'The page changed. Reopen it before deleting.' });
    await softDeletePage(call, target, revision);
    invalidateHealth();
    graphMutated();
    res.sendStatus(204);
  } finally { deletionInProgress = false; }
}));

const graphStream = graphRoute(async (req, res, call, signal) => {
  const includePages = req.path === '/api/graph/stream';
  const type = req.query.type;
  if (type !== undefined && (typeof type !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(type))) return res.status(400).json({ error: 'Invalid type' });
  const range = parseDateRange(req.query.start, req.query.end, req.query.dateField);
  if (!range) return res.status(400).json({ error: 'Invalid date range or date field' });
  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
  res.flushHeaders();
  const send = res.event ?? ((event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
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
    if (res.event) return res.status(502).json({ error: 'Graph stream ended unexpectedly' });
    send('failed', null);
  }
  if (!signal.aborted) res.end();
});
operation('graph.links', 'get', '/api/graph/links', graphStream);
operation('graph.stream', 'get', '/api/graph/stream', graphStream);

operation('search', 'get', '/api/search', brainRoute(async (req, res, { call }) => {
  const { q: query, mode = 'basic' } = req.query;
  if (typeof query !== 'string' || !query.trim() || query.length > 200) return res.status(400).json({ error: 'Invalid search query' });
  if (mode === 'semantic') return res.json(await semanticSearch(call, query.trim()));
  if (mode !== 'basic') return res.status(400).json({ error: 'Invalid search mode' });
  const results = await call('search', { query: query.trim(), limit: 50, snippet_chars: 180 });
  if (!Array.isArray(results)) throw new Error('Invalid GBrain search response');
  res.json({ results });
}));

operation('search.literal.stream', 'get', '/api/search/literal/stream', brainRoute(async (req, res, { call }) => {
  const query = req.query.q;
  if (typeof query !== 'string' || !query.trim() || query.length > 500) return res.status(400).json({ error: 'Invalid literal phrase' });
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  const signal = req.signal ? AbortSignal.any([req.signal, controller.signal]) : controller.signal;
  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
  res.flushHeaders();
  const emit = res.event ?? ((event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  try {
    await scanLiteral(call, query.trim(), { signal, emit });
  } finally {
    res.off('close', abort);
    if (!signal.aborted) res.end();
  }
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

export function startAtlas({ trustedOperationsMcpUrl = defaultMcpUrl, stdio, graphStdio, executeModel, readTrashLinkCounts, reviewTrash } = {}) {
  graph = createGraphStdioPool(graphStdio);
  readActivity = createActivityHistory(`${settingsPath(process.env.ATLAS_SETTINGS_PATH)}.activity-history.json`);
  discovery = createProjectDiscovery(() => changed('discovery'), graphMutated);
  const url = configuredMcpUrl();
  const trustedMcp = /^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/.test(trustedOperationsMcpUrl) &&
    url === trustedOperationsMcpUrl;
  const interlock = createDrainInterlock(() => changed('drain'));
  const autoDrainEnabled = () => atomDrain.autoStatus().enabled;
  http = createGBrainClient({ url, trustedMcpUrl: trustedMcp ? trustedOperationsMcpUrl : undefined });
  trustedAuthoring = trustedMcp;
  contradictionCheck = createContradictionCheck(trustedMcp ? process.env.ATLAS_GBRAIN_CLI : undefined,
    async (runId, signal) => {
      const review = await settings.readBrain(brain => evidenceReview(brain, { mode: 'contradictions' }, signal));
      return review.value?.run_id === runId;
    }, undefined, signal => listProjectChecks(http.call, signal),
    createBatchStore(`${settingsPath(process.env.ATLAS_SETTINGS_PATH)}.contradiction-batch.json`));
  cancelJob = createJobCancellation(http.call);
  linkOrphan = createOrphanLinker(http.call);
  deletionRead = trustedMcp ? localDeletionRead(process.env.ATLAS_GBRAIN_CLI) : null;
  const cli = process.env.ATLAS_GBRAIN_CLI;
  connectionStorage = trustedMcp ? localConnectionStorage(cli) : null;
  removeConnection = createConnectionRemover(http.call, deletionRead, connectionStorage,
    source => sourceBoundConnectionClient(cli, source));
  trashLinkCounts = trustedMcp ? (readTrashLinkCounts ?? localTrashLinkCounts(process.env.ATLAS_GBRAIN_CLI)) : null;
  trashReview = trustedMcp ? (reviewTrash ?? localTrashReview(process.env.ATLAS_GBRAIN_CLI)) : null;
  authoring = createAuthoring(http);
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
    trustedMcp, interlock, invalidateHealth, onChange: () => changed('drain'),
    onGraphMutation: graphMutated,
  });
  stalePageRepair = createStalePageRepair(http.call, {
    cli: process.env.ATLAS_HERMES_CLI,
    home: process.env.ATLAS_HERMES_HOME,
    trustedMcp, interlock,
    invalidateHealth, onChange: () => changed('repair'),
    onGraphMutation: graphMutated,
  });
  const host = '127.0.0.1';
  const port = Number(process.env.PORT || 4318);
  const server = app.listen(port, host, () => console.log(`GBrain Atlas: http://${host}:${server.address().port}`));
  topics = createTopics(operations, {
    health: { operation: 'operations.health', refresh: 60_000 },
    backlog: { operation: 'operations.backlog', refresh: 5000 },
    drain: { operation: 'operations.drain', refresh: 2000 },
    jobs: { operation: 'jobs.read', refresh: 2000, fixedCadence: true },
    repair: { operation: 'operations.repair' },
    discovery: { operation: 'discovery.read', paginated: true },
    'graph-mutations': { operation: 'graph-mutations.read' },
  });
  const closeSocket = attachWebSocket(server, operations, topics, process.env.ATLAS_DEV_ORIGIN ?? (process.argv.includes('--angular-dev') ? 'http://127.0.0.1:4200' : undefined));
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    closeSocket();
    server.close();
    Promise.allSettled([graph.close(), atomDrain.stop(), stalePageRepair.stop(), contradictionCheck.stop()]).then(settings.close).finally(() => process.exit(0));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startAtlas();
