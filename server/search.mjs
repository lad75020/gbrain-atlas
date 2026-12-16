import { validGraphSlug } from './connections.mjs';
import { validSource } from './malformed-pages.mjs';

const pageIdentity = (row, slug) => validGraphSlug(slug) && validSource(row?.source_id);
const snippet = text => typeof text === 'string' ? text.slice(0, 500) : undefined;

export async function semanticSearch(call, query) {
  const { rows, diagnostics, notices } = await call('query', {
    query, expand: false, return_unit: 'page', limit: 50, snippet_chars: 180,
  }, { timeout: 30_000, strict: true });
  const results = [];
  for (const row of rows) {
    // Fact rows can carry a synthetic slug such as facts/42.
    const slug = row?.result_type === 'fact' || row?.fact_id != null || row?.page_id === 0
      ? row?.page_slug : row?.slug ?? row?.page_slug;
    if (!pageIdentity(row, slug)) continue;
    results.push({ slug, source_id: row.source_id, title: row.title, type: row.type, snippet: snippet(row.snippet ?? row.chunk_text) });
  }
  const degraded = diagnostics.some(text => /\b(?:degraded|weak_semantic|held_files|partial)\b/i.test(text)) ||
    notices.some(notice => notice.kind !== 'info');
  return { results, degraded };
}

const count = value => Number.isSafeInteger(value) && value >= 0;
const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string');
const resumable = new Set(['deadline', 'limit']);
const matchLimit = 50;

export async function scanLiteral(call, phrase, {
  signal, emit, maxCalls = 120, timeMs = 180_000,
}) {
  const deadline = AbortSignal.timeout(timeMs);
  const scanSignal = AbortSignal.any([signal, deadline]);
  const reasons = new Set(), excluded = new Set(), seen = new Set();
  let after = 0, pagesScanned = 0, unreadable = 0, complete = false;
  const coverage = () => ({
    complete: complete && reasons.size === 0,
    reasons: [...reasons], pagesScanned, unreadable, matchCount: seen.size, excludedSlugPrefixes: [...excluded],
  });
  emit('progress', coverage());
  for (let attempt = 0; attempt < maxCalls; attempt++) {
    if (signal.aborted) return;
    if (deadline.aborted) { reasons.add('time_guard'); break; }
    let response;
    try {
      response = await call('search_exact', {
        phrase, source_id: '__all__', limit: matchLimit, max_seconds: 5, ...(attempt > 0 && { after }),
      }, { signal: AbortSignal.any([scanSignal]), timeout: 20_000, rejectIncomplete: false });
    } catch {
      if (signal.aborted) return;
      reasons.add(deadline.aborted ? 'time_guard' : 'request_failed');
      break;
    }
    if (signal.aborted) return;
    const { scan, degraded } = response ?? {};
    if (!Array.isArray(scan?.matches) || scan.matches.length > matchLimit) { reasons.add('invalid_response'); break; }
    if (degraded) reasons.add('degraded');
    let batch = [];
    for (const row of scan.matches) {
      if (!pageIdentity(row, row?.slug)) { reasons.add('invalid_match'); continue; }
      const { slug, source_id, title, type, matching_chunks } = row;
      const key = JSON.stringify([source_id, slug]);
      if (seen.has(key)) continue;
      seen.add(key);
      batch.push({
        slug, source_id, title: snippet(title), type: snippet(type),
        matching_chunks: count(matching_chunks) ? matching_chunks : undefined,
        snippets: Array.isArray(row.snippets)
          ? row.snippets.slice(0, 3).flatMap(item => typeof item?.text === 'string' ? [{ text: snippet(item.text) }] : [])
          : [],
      });
      if (batch.length === 20) { emit('batch', { results: batch }); batch = []; }
    }
    if (batch.length) emit('batch', { results: batch });
    if (typeof scan.complete !== 'boolean' || !count(scan.pages_scanned) || !count(scan.unreadable?.total) ||
        !strings(scan.incomplete_reasons) || !strings(scan.excluded_slug_prefixes)) {
      reasons.add('invalid_response');
      break;
    }
    pagesScanned += scan.pages_scanned;
    unreadable += scan.unreadable.total;
    if (unreadable > 0) reasons.add('unreadable_pages');
    for (const prefix of scan.excluded_slug_prefixes) excluded.add(prefix);
    for (const reason of scan.incomplete_reasons) {
      if (!resumable.has(reason) || scan.complete) reasons.add(reason);
    }
    if (deadline.aborted) { reasons.add('time_guard'); break; }
    if (scan.complete && scan.resume_after === null) { complete = true; break; }
    if (!count(scan.resume_after)) {
      if (!reasons.size || scan.incomplete_reasons.some(reason => resumable.has(reason))) {
        for (const reason of scan.incomplete_reasons) reasons.add(reason);
        reasons.add('unresumable');
      }
      break;
    }
    if (scan.resume_after <= after) { reasons.add('cursor_stalled'); break; }
    if (scan.complete) reasons.add('invalid_response');
    after = scan.resume_after;
    if (attempt + 1 === maxCalls) reasons.add('batch_guard');
    else emit('progress', coverage());
  }
  if (!signal.aborted) emit('done', coverage());
}
