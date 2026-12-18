import { createHash } from 'node:crypto';
import { identity, readEdges, validGraphSlug } from './connections.mjs';
import { exactPage, validSource } from './malformed-pages.mjs';

export const orphanWriteSource = 'brain';
// Verified against GBrain's bundled manifest. The MCP operation reports a
// content identity and a count, but does not return the verb declarations.
const supportedPack = 'gbrain-base-v2@1.8.0+10d9451c';
const declaredLinkTypes = Object.freeze([
  'relates_to', 'advises', 'appeared_in', 'attended', 'attributed_to', 'authored',
  'awaiting_reply_from', 'derived_from', 'discusses', 'founded', 'hosted', 'invested_in',
  'mentions', 'owes_to', 'partner_of', 'redirects_to', 'sourced_from', 'supersedes', 'works_at',
]);
const validLinkType = type => typeof type === 'string' && type === type.trim() && /^[a-z][a-z0-9_]{0,127}$/.test(type);

export async function readOrphanLinkTypes(call, signal) {
  const deadline = AbortSignal.any([AbortSignal.timeout(6_000), ...(signal ? [signal] : [])]);
  try {
    const pack = await call('get_active_schema_pack', {}, { ...strict(deadline), timeout: 6_000 });
    deadline.throwIfAborted();
    return pack?.identity === supportedPack && pack.link_types_count === declaredLinkTypes.length &&
      !pack.error && !pack.degraded ? declaredLinkTypes : [];
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}
const pageSize = 100;
const lookupSize = 50;
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const validText = s => typeof s === 'string' && s.length > 0;
const readable = row => validText(row?.slug) && row.slug.length <= 300 && validSource(row.source_id);
const writable = slug => validGraphSlug(slug) && slug === slug.toLowerCase().normalize('NFC');
const live = row => !row.deleted_at && !row.ambiguous && !row.quarantined && !row.file_held && !row.fence_held;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sortPages = (a, b) => compare(a.type, b.type) || compare(a.slug, b.slug) || compare(a.source_id, b.source_id);
const summary = row => ({
  slug: row.slug, source_id: row.source_id, type: row.type || 'Unknown', title: row.title || row.slug,
  domain: typeof row.domain === 'string' ? row.domain : null, linkable: row.source_id === orphanWriteSource && writable(row.slug),
});
const validSummary = row => readable(row) && (row.type == null || typeof row.type === 'string') &&
  (row.title == null || typeof row.title === 'string');
const cursorValid = cursor => validText(cursor) && cursor.length <= 4096 && cursor === cursor.trim() && !/[\x00-\x1f\x7f]/.test(cursor);
const strict = signal => ({ signal: signal && AbortSignal.any([signal]), strict: true });

async function readTool(brain, name, signal) {
  return brain.mode !== 'stdio' || (await brain.tools({ signal })).has(name);
}

export async function listOrphans(brain, signal, { includeExcluded = false } = {}) {
  const deadline = AbortSignal.any([AbortSignal.timeout(35_000), ...(signal ? [signal] : [])]);
  const rows = new Map(), cursors = new Set();
  let total = null, excluded = null, connectorRendersExcluded = null, cursor;
  const result = (state, message) => ({
    state, message, pages: [...rows.values()].sort(sortPages), total,
    excluded: includeExcluded ? null : excluded,
    connectorRendersExcluded: includeExcluded ? null : connectorRendersExcluded,
  });
  try {
    if (!await readTool(brain, 'find_orphans', deadline)) return result('unavailable', 'GBrain does not offer islanded orphan listing on this transport.');
    do {
      deadline.throwIfAborted();
      const page = await brain.call('find_orphans', {
        mode: 'islanded', limit: pageSize, ...(includeExcluded && { include_pseudo: true }), ...(cursor && { cursor }),
      }, strict(deadline));
      deadline.throwIfAborted();
      if (page?.error || !Array.isArray(page?.orphans) || page.orphans.length > pageSize ||
          !validCount(page.total_orphans) || typeof page.complete !== 'boolean' ||
          [page.excluded, page.connector_renders_excluded].some(n => n != null && !validCount(n))) {
        throw new Error('Invalid orphan window');
      }
      const window = new Map();
      for (const row of page.orphans) {
        if (!validSummary(row) || !live(row) || rows.has(identity(row)) || window.has(identity(row))) {
          throw new Error('Invalid or repeated orphan');
        }
        window.set(identity(row), summary(row));
      }
      if ((total !== null && (total !== page.total_orphans || excluded !== (page.excluded ?? null) ||
          connectorRendersExcluded !== (page.connector_renders_excluded ?? null))) ||
          rows.size + window.size > page.total_orphans) throw new Error('Orphan coverage changed');
      total = page.total_orphans;
      excluded = page.excluded ?? null;
      connectorRendersExcluded = page.connector_renders_excluded ?? null;
      for (const [key, row] of window) rows.set(key, row);
      if (page.complete && page.next_cursor == null && rows.size === total) return result('complete', '');
      if (page.complete || !window.size || rows.size >= total ||
          !cursorValid(page.next_cursor) || cursors.has(page.next_cursor)) break;
      cursor = page.next_cursor;
      cursors.add(cursor);
    } while (true);
  } catch {
    signal?.throwIfAborted();
    if (total === null) return result('unavailable', 'GBrain could not return a valid islanded orphan listing.');
  }
  return result('partial', 'GBrain did not complete the orphan scan. Refresh to try again.');
}

export const validLinkSearch = ({ q, slug, sourceId }) => writable(slug) && sourceId === orphanWriteSource &&
  typeof q === 'string' && /^[\p{L}\p{N}\p{M}._/-]{1,100}$/u.test(q);

export async function searchOrphanTargets(brain, { q, slug, sourceId }, signal) {
  const needle = q.toLowerCase().normalize('NFC');
  const deadline = AbortSignal.any([AbortSignal.timeout(8_000), ...(signal ? [signal] : [])]);
  try {
    if (!await readTool(brain, 'find_pages', deadline)) throw new Error('Unsupported tool');
    const result = await brain.call('find_pages', { pattern: `*${needle}*`, source_id: sourceId, limit: lookupSize }, strict(deadline));
    if (result?.error || !Array.isArray(result?.pages) || result.pages.length > lookupSize ||
        !validCount(result.total) || result.total < result.pages.length ||
        result.complete !== (result.total === result.pages.length) ||
        (result.hidden_prefixes != null && (!Array.isArray(result.hidden_prefixes) ||
          !result.hidden_prefixes.every(validText)))) {
      throw new Error('Invalid page lookup');
    }
    const matches = new Map();
    for (const row of result.pages) {
      if (validSummary(row) && live(row) && row.source_id === sourceId && writable(row.slug) &&
          row.slug !== slug && row.slug.includes(needle)) matches.set(row.slug, summary(row));
    }
    return { state: result.complete ? 'complete' : 'partial', hiddenPrefixes: result.hidden_prefixes ?? [],
      pages: [...matches.values()].sort((a, b) => compare(a.slug, b.slug)) };
  } catch {
    signal?.throwIfAborted();
    return { state: 'unavailable', hiddenPrefixes: [], pages: [] };
  }
}

async function resolveEndpoint(call, target, signal) {
  const { slug, source_id } = target;
  const get = scope => call('get_page', { slug, body: 'none', ...scope }, {
    ...strict(signal), allowBodyOmission: true,
  });
  const [qualified, unqualified] = await Promise.all([get({ source_id }), get({})]);
  const matches = page => exactPage(page, slug, source_id) && live(page) && !page.has_more &&
    (!page.truncated || page.body === 'none');
  if (!matches(qualified) || !matches(unqualified)) return false;
  // An unqualified get can prefer the default source when the slug has twins.
  const seen = new Set();
  let exact = 0;
  for (let offset = 0; ; ) {
    const rows = await call('list_pages', { slug_prefix: slug, sort: 'slug', limit: pageSize, offset }, strict(signal));
    if (!Array.isArray(rows) || rows.length > pageSize) return false;
    for (const row of rows) {
      if (!readable(row) || !row.slug.startsWith(slug) || seen.has(identity(row))) return false;
      seen.add(identity(row));
      if (row.slug === slug && (!matches(row) || ++exact > 1)) return false;
    }
    const more = rows.notices?.some(notice => notice.code === 'listing_truncated') ||
      rows.at(-1)?.has_more || rows.at(-1)?.truncated || rows.at(-1)?.next_cursor != null;
    if (!more && rows.length < pageSize) return exact === 1;
    if (!rows.length) return false;
    offset += rows.length;
  }
}

const outcome = (status, state, message) => ({ status, body: { state, message } });
const verified = () => outcome(200, 'linked', 'Link verified.');
const unverified = () => outcome(502, 'unverified', 'Atlas could not verify the link. The list may be stale. Check the link before retrying.');

export function createOrphanLinker(call) {
  const busy = new Set(), pending = new Map();
  const pendingRequests = new Map();
  return async body => {
    const { slug, targetSlug, sourceId, requestId, linkType, checkOnly = false } = body ?? {};
    if (!writable(slug) || !writable(targetSlug) || slug === targetSlug || sourceId !== orphanWriteSource ||
        typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId) ||
        typeof checkOnly !== 'boolean') return outcome(400, 'blocked', 'Choose two different pages in the brain source.');
    if (!validLinkType(linkType)) return outcome(400, 'blocked', 'Choose a declared GBrain link type.');
    const from = { slug, source_id: sourceId }, to = { slug: targetSlug, source_id: sourceId };
    const key = identity(from), targetKey = identity(to);
    const hash = createHash('sha256').update(JSON.stringify([key, targetKey, linkType, requestId])).digest('hex');
    const provenance = 'atlas-orphans-' + hash.slice(0, 32);
    const locks = [key, targetKey, requestId];
    if (locks.some(lock => busy.has(lock))) return outcome(409, 'busy', 'A link request involving this page or request ID is in progress.');
    if ((pending.has(key) && pending.get(key) !== provenance) ||
        (pendingRequests.has(requestId) && pendingRequests.get(requestId) !== provenance)) {
      return outcome(409, 'stale', 'A previous write for this page is still unverified. The list may be stale.');
    }
    for (const lock of locks) busy.add(lock);
    const hasOwnEdge = outgoing => outgoing.some(edge => identity(edge.to) === targetKey &&
      edge.type === linkType && edge.source === provenance);
    const readOwnEdge = signal => readEdges(call, from, 'outgoing', signal, { link_type: linkType });
    const confirm = () => {
      pending.delete(key);
      pendingRequests.delete(requestId);
      return verified();
    };
    try {
      const signal = AbortSignal.timeout(12_000);
      if (checkOnly || pending.has(key)) {
        return hasOwnEdge(await readOwnEdge(signal)) ? confirm() : unverified();
      }
      const [fromResolved, toResolved, linkTypes] = await Promise.all([
        resolveEndpoint(call, from, signal),
        resolveEndpoint(call, to, signal),
        readOrphanLinkTypes(call, signal),
      ]);
      if (!fromResolved || !toResolved) return outcome(409, 'stale', 'A page is unavailable or its slug is ambiguous. Refresh the list and choose again.');
      // The islanded scan counts edges to live pages across visible sources,
      // including dated relationships outside their validity interval.
      const scope = { source_id: '__all__', status: 'all' };
      const [outgoing, incoming] = await Promise.all([
        readEdges(call, from, 'outgoing', signal, scope), readEdges(call, from, 'incoming', signal, scope),
      ]);
      if (hasOwnEdge(outgoing)) return confirm();
      if (outgoing.some(edge => identity(edge.to) === targetKey) || incoming.some(edge => identity(edge.from) === targetKey)) {
        return outcome(409, 'stale', 'A link already exists between these pages. Refresh the list.');
      }
      if (outgoing.length || incoming.length) return outcome(409, 'stale', 'This page now has links. Refresh the list.');
      if (!linkTypes.length) return outcome(502, 'blocked', 'Atlas could not verify the active GBrain link types.');
      if (!linkTypes.includes(linkType)) return outcome(400, 'blocked', 'Choose a link type declared by the active GBrain schema.');
      signal.throwIfAborted();
      pending.set(key, provenance);
      pendingRequests.set(requestId, provenance);
      try {
        await call('add_link', { from: slug, to: targetSlug, link_type: linkType, link_source: provenance, request_id: requestId }, {
          strict: true, timeout: 12_000, signal: AbortSignal.timeout(12_000),
        });
      } catch {
        // A failed response can follow a committed write. Reconcile with a fresh read.
      }
      return hasOwnEdge(await readOwnEdge(AbortSignal.timeout(12_000))) ? confirm() : unverified();
    } catch {
      return checkOnly || pending.has(key) ? unverified()
        : outcome(502, 'blocked', 'Atlas could not complete its live endpoint and link checks.');
    } finally {
      for (const lock of locks) busy.delete(lock);
    }
  };
}
