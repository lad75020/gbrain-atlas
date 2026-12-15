import { drainJobs, drainQuery, isMalformed, latestExtractionReport } from './drain-health.mjs';
import { mapLimited } from './gbrain.mjs';

export const validSource = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
export const validSlug = value => typeof value === 'string' && value.length <= 300 &&
  /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/.test(value);
export const exactPage = (page, slug, sourceId) => page?.slug === slug &&
  page.source_id === sourceId && !page.resolved_slug && !page.deleted_at && !page.error;

export async function malformedReport(call) {
  const signal = AbortSignal.timeout(15000);
  const jobs = drainJobs(await call('list_jobs', drainQuery, { signal }));
  if (!jobs) throw new Error('Invalid drain history');
  const latest = latestExtractionReport(jobs);
  if (!latest) return { at: null, incomplete: true, items: [] };
  const { job, time } = latest;
  const { result } = job;
  const sourceId = job.data?.sourceId === undefined ? 'default' : job.data.sourceId;
  const failures = Array.isArray(result.failures) ? result.failures : [];
  const items = await mapLimited(failures.filter(isMalformed), 4, async failure => {
    const unavailable = { title: 'Unresolved extraction item', target: null };
    if (!validSource(sourceId) || !validSlug(failure.source)) return unavailable;
    const slug = failure.source;
    try {
      const page = await call('get_page', { slug, source_id: sourceId }, { signal });
      if (exactPage(page, slug, sourceId)) {
        return { title: typeof page.title === 'string' && !page.quoted ? page.title.slice(0, 200) : slug, target: { slug, sourceId } };
      }
    } catch { /* An unreadable item must not become an actionable page. */ }
    return unavailable;
  });
  return { at: new Date(time).toISOString(), incomplete: result.omitted_failure_count !== 0 || failures.length !== result.failure_count, items };
}

export function editableMarkdown(page, slug, sourceId) {
  return exactPage(page, slug, sourceId) && !page.quoted && !page.quarantined && !page.file_held && !page.fence_held &&
    !page.next && !page.next_cursor && !page.truncated && !page.window &&
    typeof page.revision === 'string' && page.revision && typeof page.content === 'string' &&
    /^---\r?\n/.test(page.content) && Buffer.byteLength(page.content) <= 256 * 1024;
}

export function markdownChange(before, after) {
  // Use an anchored patch so GBrain preserves sections omitted from the read.
  const old = Array.from(before), next = Array.from(after);
  let start = 0, tail = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  while (tail < old.length - start && tail < next.length - start &&
    old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  // Include nearby line context where available to avoid matching common words.
  while (start && old[start - 1] !== '\n') start--;
  while (tail && old[old.length - tail] !== '\n') tail--;
  if (start + tail === old.length) {
    if (tail) { do { tail--; } while (tail && old[old.length - tail] !== '\n'); }
    else { do { start--; } while (start && old[start - 1] !== '\n'); }
  }
  return { old_text: old.slice(start, old.length - tail).join(''), new_text: next.slice(start, next.length - tail).join('') };
}
