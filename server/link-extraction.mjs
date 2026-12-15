import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { complete, count } from './health-values.mjs';

const batchSize = 25;
const stale = ['extract', '--stale'];
const failureFields = ['failed', 'skipped_changed', 'skipped_attendance_incomplete',
  'skipped_concurrent_write', 'skipped_lock_busy', 'skipped_unknown_source'];

export function createLinkExtraction(cli, sourceId = 'brain', execute = promisify(execFile)) {
  const scoped = [...stale, '--source-id', sourceId, '--limit', String(batchSize)];
  async function json(args, timeout, signal) {
    try {
      signal?.throwIfAborted();
      const { stdout } = await execute(cli, args, { timeout, signal, maxBuffer: 128 * 1024, killSignal: 'SIGKILL', shell: false });
      const value = JSON.parse(stdout);
      return complete(value) && value.complete !== false ? value : null;
    } catch { return null; }
  }
  return {
    async idle(signal) {
      const report = await json(['status', '--json'], 8000, signal);
      if (report?.complete !== true || !complete(report.queue) || !count(report.queue.active) || !count(report.queue.waiting) ||
          !Array.isArray(report.locks) || !report.locks.every(lock => typeof lock?.id === 'string' && lock.id)) return null;
      return report.queue.active === 0 && report.queue.waiting === 0 &&
        !report.locks.some(({ id }) => id === 'gbrain-cycle' || id.startsWith('gbrain-cycle:'));
    },
    async backlog(signal) {
      const report = await json([...scoped, '--dry-run', '--json'], 30_000, signal);
      if (report?.action !== 'extract_stale_dry_run' || report.complete !== true || report.limit !== batchSize ||
          !count(report.stale_pages) || !count(report.mention_due_pages) ||
          report.selected_stale_pages !== Math.min(batchSize, report.stale_pages) ||
          report.selected_mention_due_pages !== Math.min(batchSize - report.selected_stale_pages, report.mention_due_pages)) return null;
      // A page may need both passes. This counts pending passes, not distinct pages.
      const remaining = report.stale_pages + report.mention_due_pages;
      return count(remaining) ? remaining : null;
    },
    async run() {
      const report = await json([...scoped, '--json'], 10 * 60_000);
      return report?.action === 'extract_stale_done' && report.complete === true &&
        count(report.pages_processed) && report.pages_processed <= batchSize && count(report.stale_remaining) &&
        report.budget_hit !== true && failureFields.every(field => (report[field] ?? 0) === 0) &&
        (report.systemic === undefined || (Array.isArray(report.systemic) && report.systemic.length === 0));
    },
  };
}
