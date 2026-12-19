import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { mapLimited } from './gbrain.mjs';
import { listProjectPages, pageTitle } from './project-discovery.mjs';
import { recordReport } from './contradiction-batch.mjs';

export const contradictionCheckScope = { limit: 3, budgetUsd: 0.25, timeoutSeconds: 90, maxParallel: 4 };
const { limit, budgetUsd, timeoutSeconds, maxParallel } = contradictionCheckScope;
const command = ['eval', 'suspected-contradictions', 'run'];
const reportOptions = ['--budget-usd', String(budgetUsd), '--json'];
const captureArgs = [...command, '--from-capture', '--limit', String(limit), ...reportOptions];
const validReport = (report, max) => report?.schema_version === 1 && report.run_status === 'ok' &&
  typeof report.run_id === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}(?:-\d{2}-|:\d{2}:)\d{2}\.\d{3}Z$/.test(report.run_id) &&
  Number.isInteger(report.queries_evaluated) && report.queries_evaluated > 0 && report.queries_evaluated <= max;

export async function listProjectNames(call, signal) {
  return (await listProjectChecks(call, signal)).map(page => page.title);
}

export async function listProjectChecks(call, signal) {
  return (await listProjectPages(call, signal)).map(page => {
    const raw = pageTitle(page);
    const title = typeof raw === 'string' ? raw.trim() : '';
    if (!title || /[\u0000-\u001f\u007f]/.test(title) || title.startsWith('[quoted conversation excerpt from ') ||
        Buffer.byteLength(title) > 4096) throw new Error('Invalid project title');
    return { title, slug: page.slug, sourceId: page.source_id };
  });
}

export function createContradictionCheck(cli, verify, execute = promisify(execFile), projects = async () => [], store) {
  const controller = new AbortController();
  const { signal } = controller;
  let current = { state: 'idle' };
  let done;
  let batch;
  let storageFailed = false;
  const checkpoint = () => {
    try { store?.save(batch); } catch { storageFailed = true; }
  };
  const parse = stdout => { try { return JSON.parse(stdout); } catch { return null; } };
  const retain = (report, project, status, max) => {
    if (!store) return;
    batch.runs.push(recordReport(validReport(report, max) ? report : null, project, status));
    checkpoint();
  };
  const run = args => execute(cli, args, {
    timeout: timeoutSeconds * 1000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, signal,
  });
  function available() {
    try {
      if (!cli || !isAbsolute(cli)) return false;
      accessSync(cli, constants.X_OK);
      return statSync(cli).isFile();
    } catch {
      return false;
    }
  }

  return {
    status: () => ({ ...current, ...contradictionCheckScope, available: available() && !controller.signal.aborted }),
    batch() {
      if (batch) return { ...batch, storageFailed, active: current.state === 'running' };
      return store?.load() ?? null;
    },
    start() {
      if (current.state === 'running') return { status: 409, body: current };
      if (!available() || controller.signal.aborted) return { status: 503, body: { state: 'unavailable' } };
      current = { state: 'running', phase: 'inventory', startedAt: new Date().toISOString() };
      const started = current;
      storageFailed = false;
      batch = { id: randomUUID(), startedAt: started.startedAt, projectsTotal: null, runs: [] };
      checkpoint();
      done = (async () => {
        let state = 'failed';
        let reason;
        try {
          if (storageFailed) {
            reason = 'batch_storage_unavailable';
            return;
          }
          const names = await projects(AbortSignal.any([signal, AbortSignal.timeout(timeoutSeconds * 1000)]));
          signal.throwIfAborted();
          batch.projectsTotal = names.length;
          checkpoint();
          current = { ...started, phase: 'projects', projectsTotal: names.length, projectsDone: 0, projectsFailed: 0 };
          await mapLimited(names, maxParallel, async input => {
            if (signal.aborted) return;
            const name = typeof input === 'string' ? input : input.title;
            const project = typeof input === 'string' ? null : { slug: input.slug, sourceId: input.sourceId };
            let failed = false;
            let report;
            try {
              const { stdout } = await run([...command, '--query', `What do you know about project ${name}?`, ...reportOptions]);
              report = parse(stdout);
              failed = !validReport(report, 1);
            } catch (error) {
              failed = true;
              report = parse(error?.stdout);
            }
            retain(report, project, failed ? validReport(report, 1) ? 'partial' : 'failed' : 'ok', 1);
            current = { ...current, projectsDone: current.projectsDone + 1, projectsFailed: current.projectsFailed + Number(failed) };
          });
          signal.throwIfAborted();
          current = { ...current, phase: 'captured' };
          const { stdout } = await run([...captureArgs]);
          state = 'unverified';
          const report = JSON.parse(stdout);
          retain(report, null, validReport(report, limit) ? 'ok' : 'failed', limit);
          if (report?.run_status === 'judge_failed') state = 'failed';
          if (validReport(report, limit) && await verify(report.run_id, AbortSignal.any([signal, AbortSignal.timeout(6000)]))) {
            state = 'verified';
          }
        } catch (error) {
          // Expose only a fixed reason code, never raw CLI output.
          if (!signal.aborted && current.phase === 'inventory') reason = 'project_inventory_unavailable';
          if (current.phase === 'captured' && error?.code === 2 && typeof error.stderr === 'string' &&
              /^--from-capture: no rows in eval_candidates\./m.test(error.stderr)) {
            reason = 'no_captured_queries';
          }
          if (current.phase === 'captured' && !batch.runs.some(run => !run.project)) {
            const report = parse(error?.stdout);
            retain(report, null, reason === 'no_captured_queries' ? 'no_captured_queries' : validReport(report, limit) ? 'partial' : 'failed', limit);
          }
        } finally {
          const { phase, ...progress } = current;
          batch.finishedAt = new Date().toISOString();
          checkpoint();
          current = { ...progress, state: storageFailed && !reason ? 'unverified' : state,
            ...(reason && { reason }), finishedAt: batch.finishedAt };
        }
      })();
      return { status: 202, body: started, done };
    },
    stop() {
      controller.abort();
      return done;
    },
  };
}
