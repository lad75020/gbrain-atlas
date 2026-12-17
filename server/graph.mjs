import { asLink, mapLimited } from './gbrain.mjs';
import { graphConcurrency } from './graph-stdio.mjs';
import { readLinkWindows } from './connections.mjs';

const batchSize = 100;
const createdByClient = new WeakMap();

export function parseDateRange(start, end, field = 'updated') {
  if (field !== 'updated' && field !== 'created') return null;
  const day = value => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return NaN;
    const ts = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(ts) && new Date(ts).toISOString().slice(0, 10) === value ? ts : NaN;
  };
  const from = day(start), through = day(end);
  if (Number.isNaN(from) || Number.isNaN(through) || from > through) return null;
  return { from, until: through === undefined ? undefined : through + 86400000, field };
}

async function creationTime(call, page, signal, cache) {
  const listed = Date.parse(page.created_at);
  if (Number.isFinite(listed)) return listed;
  // The installed MCP's list projection omits created_at. Keep only the
  // scalar timestamp, scoped to this client and the listed page version.
  const key = JSON.stringify([page.source_id, page.slug, page.updated_at]);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  signal?.throwIfAborted();
  const detail = await call('get_page', { slug: page.slug, ...(page.source_id ? { source_id: page.source_id } : {}) }, { signal });
  if (detail?.error === 'page_not_found' || detail?.resolved_slug) return NaN;
  if (detail?.slug !== page.slug || (page.source_id && detail.source_id !== page.source_id)) {
    throw new Error('GBrain did not return the exact page for creation-date filtering');
  }
  const created = Date.parse(detail?.created_at);
  if (Number.isFinite(created)) {
    if (cache.size >= 20000) cache.delete(cache.keys().next().value);
    cache.set(key, created);
  }
  return created;
}

export async function loadAllPages(call, type, { preview = false, signal, range = {}, onBatch, onMatch, onWindow, collect = true } = {}) {
  const pages = [];
  const seen = onBatch && new Set();
  const { from, until, field } = range;
  const bounded = from !== undefined || until !== undefined;
  const byCreation = bounded && field === 'created';
  let cache;
  if (byCreation) {
    cache = createdByClient.get(call) ?? new Map();
    createdByClient.set(call, cache);
  }
  const updatedAfter = byCreation || from === undefined ? {} : { updated_after: new Date(from - 1).toISOString() };
  const matches = time => Number.isFinite(time) && (from === undefined || time >= from) && (until === undefined || time < until);
  for (let offset = 0; ; offset += batchSize) {
    signal?.throwIfAborted();
    const batch = await call('list_pages', {
      limit: batchSize, offset, sort: byCreation ? 'slug' : 'updated_desc', ...(type ? { type } : {}), ...updatedAfter,
    }, { signal });
    signal?.throwIfAborted();
    if (!Array.isArray(batch)) throw new Error('GBrain did not return a page listing');
    // Activity can publish each group of timestamp lookups without waiting for the whole page window.
    const windowSize = byCreation && onWindow ? graphConcurrency : batchSize;
    for (let start = 0; start < Math.max(1, batch.length); start += windowSize) {
      const rows = batch.slice(start, start + windowSize);
      const creationTimes = byCreation ? await mapLimited(rows, graphConcurrency, page => creationTime(call, page, signal, cache)) : [];
      signal?.throwIfAborted();
      const matching = bounded
        ? rows.filter((page, index) => {
          const time = byCreation ? creationTimes[index] : Date.parse(page.updated_at);
          if (!matches(time)) return false;
          onMatch?.(page, time);
          return true;
        })
        : rows;
      const distinct = seen ? matching.filter(page => {
        const key = JSON.stringify([page.source_id, page.slug]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }) : matching;
      if (collect) pages.push(...distinct);
      if (distinct.length) onBatch?.(distinct);
      onWindow?.();
    }
    if (preview && byCreation && pages.length) return pages;
    if (preview && pages.length >= batchSize) return pages.slice(0, batchSize);
    if (batch.length < batchSize) return pages;
  }
}

export async function loadAllLinks(call, pages, { signal, onBatch } = {}) {
  let linkErrors = 0;
  const visible = new Set(pages.map(page => page.slug));
  const links = [];
  const windowSize = onBatch ? batchSize : Math.max(1, pages.length);
  for (let offset = 0; offset < pages.length; offset += windowSize) {
    const batch = await mapLimited(pages.slice(offset, offset + windowSize), graphConcurrency, async page => {
      const pageLinks = [];
      try {
        for await (const rows of readLinkWindows(call, 'get_links', { slug: page.slug }, signal)) {
          for (const row of rows) {
            if (typeof row?.from_slug !== 'string' || typeof row?.to_slug !== 'string') {
              throw new Error('GBrain returned an invalid graph link.');
            }
            pageLinks.push(asLink(row));
          }
        }
        return pageLinks;
      } catch {
        signal?.throwIfAborted();
        linkErrors++;
        return [];
      }
    });
    signal?.throwIfAborted();
    const edges = batch.flat().filter(link => visible.has(link.from) && visible.has(link.to));
    for (const edge of edges) links.push(edge);
    onBatch?.({ links: edges, linkErrors });
  }
  return { links, linkErrors };
}
