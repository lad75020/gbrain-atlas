import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

const rounded = value => Math.round(value * 10) / 10;
const routes = new Set(['/api/graph', '/api/graph/links', '/api/graph/stream', '/api/page', '/api/search', '/api/health', '/api/health/operations', '/api/operations/atom-drain', '/api/operations/atom-drain/backlog', '/api/operations/atom-drain/auto']);
const tools = new Set(['get_stats', 'list_pages', 'get_page', 'get_links', 'get_backlinks', 'search', 'get_brain_identity', 'get_health', 'get_status_snapshot', 'run_doctor', 'get_job_stats', 'list_jobs', 'get_job', 'quarantine_list', 'sources_list']);
const outcomes = new Set(['ok', 'timeout', 'aborted', 'incomplete', 'session_lost', 'error']);

export function createPerformance({ threshold = 1000, emit = event => console.log(`atlas-perf ${JSON.stringify(event)}`) } = {}) {
  const context = new AsyncLocalStorage();
  const lastBackground = new Map();
  let sequence = 0;
  let inFlight = 0;
  const log = event => emit({ at: new Date().toISOString(), ...event });
  return {
    request(route, method) {
      const started = performance.now();
      const scope = { id: ++sequence, route, method, mcp: {}, stagesMs: {}, pendingCalls: 0, closed: false };
      return {
        run: fn => context.run(scope, fn),
        finish(status, outcome) {
          if (scope.closed) return;
          scope.closed = true;
          const { id, mcp, stagesMs, pendingCalls, queueStatus } = scope;
          const durationMs = rounded(performance.now() - started);
          if (durationMs >= threshold || status >= 400 || outcome !== 'finished' || queueStatus === 'unavailable' ||
              Object.values(mcp).some(row => Object.keys(row.outcomes).some(key => key !== 'ok'))) {
            log({ event: 'request', id, route, method, status, outcome, durationMs, mcp, stagesMs, pendingCalls, queueStatus });
          }
        },
      };
    },
    middleware(req, res, next) {
      if (!routes.has(req.path) || !['GET', 'POST'].includes(req.method)) return next();
      const request = this.request(req.path, req.method);
      res.once('finish', () => request.finish(res.statusCode, 'finished'));
      res.once('close', () => request.finish(res.headersSent ? res.statusCode : null, 'disconnected'));
      return request.run(next);
    },
    stage(name) {
      const scope = context.getStore();
      const start = performance.now();
      return () => { if (scope && !scope.closed) scope.stagesMs[name] = rounded(performance.now() - start); };
    },
    queueStatus(status) {
      const scope = context.getStore();
      if (scope && ['clear', 'pending', 'unavailable', 'submitting', 'repairing', 'extracting-links', 'read-only'].includes(status)) scope.queueStatus = status;
    },
    mcp(transport, name) {
      const scope = context.getStore();
      const key = `${transport}:${tools.has(name) ? name : 'other'}`;
      const start = performance.now();
      const concurrency = ++inFlight;
      if (scope && !scope.closed) scope.pendingCalls++;
      return { finish({ outcome, connectMs, rpcMs, decodeMs, deadlineMs }) {
        inFlight--;
        outcome = outcomes.has(outcome) ? outcome : 'error';
        const durationMs = rounded(performance.now() - start);
        if (scope && !scope.closed) {
          scope.pendingCalls--;
          const row = scope.mcp[key] ??= { count: 0, outcomes: {}, totalMs: 0, maxMs: 0, maxConnectMs: 0, maxRpcMs: 0, maxDecodeMs: 0, peakInFlight: 0 };
          row.count++;
          row.outcomes[outcome] = (row.outcomes[outcome] ?? 0) + 1;
          row.totalMs = rounded(row.totalMs + durationMs);
          row.maxMs = Math.max(row.maxMs, durationMs);
          row.maxConnectMs = Math.max(row.maxConnectMs, rounded(connectMs));
          row.maxRpcMs = Math.max(row.maxRpcMs, rounded(rpcMs));
          row.maxDecodeMs = Math.max(row.maxDecodeMs, rounded(decodeMs));
          row.peakInFlight = Math.max(row.peakInFlight, concurrency);
          return;
        }
        // Bound noise from background polling and calls that outlive a disconnected browser.
        const bucket = `${key}:${outcome}`;
        if ((durationMs >= threshold || outcome !== 'ok') && start - (lastBackground.get(bucket) ?? -Infinity) >= 5000) {
          lastBackground.set(bucket, start);
          log({ event: 'mcp', id: scope?.id, tool: key, outcome, durationMs, connectMs: rounded(connectMs), rpcMs: rounded(rpcMs), decodeMs: rounded(decodeMs), sdkTimeoutMs: deadlineMs, inFlight: concurrency });
        }
      } };
    },
  };
}

export const atlasPerformance = createPerformance();
