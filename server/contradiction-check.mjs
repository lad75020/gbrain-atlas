import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

export const contradictionCheckScope = { limit: 3, budgetUsd: 0.25, timeoutSeconds: 90 };
const { limit, budgetUsd, timeoutSeconds } = contradictionCheckScope;
const args = ['eval', 'suspected-contradictions', 'run', '--from-capture',
  '--limit', String(limit), '--budget-usd', String(budgetUsd), '--json'];

export function createContradictionCheck(cli, verify, execute = promisify(execFile)) {
  const controller = new AbortController();
  let current = { state: 'idle' };
  let done;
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
    start() {
      if (current.state === 'running') return { status: 409, body: current };
      if (!available() || controller.signal.aborted) return { status: 503, body: { state: 'unavailable' } };
      current = { state: 'running', startedAt: new Date().toISOString() };
      const started = current;
      done = (async () => {
        let state = 'failed';
        try {
          const { stdout } = await execute(cli, [...args], {
            timeout: timeoutSeconds * 1000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, signal: controller.signal,
          });
          state = 'unverified';
          const report = JSON.parse(stdout);
          if (report?.run_status === 'judge_failed') state = 'failed';
          if (report?.schema_version === 1 && report.run_status === 'ok' && typeof report.run_id === 'string' &&
              /^\d{4}-\d{2}-\d{2}T\d{2}(?:-\d{2}-|:\d{2}:)\d{2}\.\d{3}Z$/.test(report.run_id) &&
              Number.isInteger(report.queries_evaluated) && report.queries_evaluated > 0 && report.queries_evaluated <= limit &&
              await verify(report.run_id, AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]))) {
            state = 'verified';
          }
        } catch {
          // CLI output and diagnostics can contain private brain data.
        } finally {
          current = { ...started, state, finishedAt: new Date().toISOString() };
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
