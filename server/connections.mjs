import { exactPage, validSlug, validSource } from './malformed-pages.mjs';
import { mapLimited } from './gbrain.mjs';

export const identity = page => JSON.stringify([page.source_id, page.slug]);
export const validIdentity = page => validSlug(page?.slug) && validSource(page?.source_id);
export const validGraphSlug = slug => typeof slug === 'string' && slug.length <= 300 &&
  /^[\p{L}\p{N}\p{M}][\p{L}\p{N}\p{M}._-]*(?:\/[\p{L}\p{N}\p{M}][\p{L}\p{N}\p{M}._-]*)*$/u.test(slug);
const graphIdentity = page => validGraphSlug(page.slug) && validSource(page.source_id);
const endpoint = (row, side) => ({ slug: row?.[side + '_slug'], source_id: row?.[side + '_source_id'] });
const incomplete = message => new Error(message);

// Give the MCP SDK a per-request signal. A deep walk otherwise accumulates
// transport abort listeners on its shared traversal signal.
async function graphRead(call, name, args, signal) {
  signal?.throwIfAborted();
  return call(name, args, { strict: true, signal: signal && AbortSignal.any([signal]) });
}

export async function readExactPage(call, target, signal, extra = {}) {
  const page = await graphRead(call, 'get_page', { slug: target.slug, source_id: target.source_id, ...extra }, signal);
  const bodyOmitted = extra.body === 'none' && page?.body === 'none';
  if (!exactPage(page, target.slug, target.source_id) || (!bodyOmitted && page.truncated) || page.has_more ||
      page.deleted_at || page.quarantined || page.file_held || page.fence_held) {
    throw incomplete('The exact page is unavailable or incomplete.');
  }
  return page;
}

const hasContinuation = row => row?.truncated || row?.has_more || row?.next_cursor != null;

export async function* readLinkWindows(call, name, args, signal) {
  const cursors = new Set();
  let cursor;
  do {
    const rows = await graphRead(call, name, {
      ...args, limit: 100, ...(cursor && { cursor }),
    }, signal);
    signal?.throwIfAborted();
    if (!Array.isArray(rows)) throw incomplete('GBrain did not return a complete link window.');
    const continuation = rows.at(-1)?.next_cursor;
    if (rows.slice(0, -1).some(hasContinuation)) {
      throw incomplete('GBrain returned a misplaced link continuation.');
    }
    const truncated = rows.notices?.some(notice => notice.code === 'listing_truncated') ||
      hasContinuation(rows.at(-1));
    if (truncated && (typeof continuation !== 'string' || !continuation.trim() ||
        continuation !== continuation.trim() || /[\x00-\x1f\x7f]/.test(continuation) || cursors.has(continuation))) {
      throw incomplete('GBrain did not provide a usable link continuation.');
    }
    yield rows;
    cursor = truncated ? continuation : undefined;
    if (cursor) cursors.add(cursor);
  } while (cursor);
}

export async function readEdges(call, target, direction, signal, selectors = {}) {
  const outgoing = direction === 'outgoing';
  const name = outgoing ? 'get_links' : 'get_backlinks';
  const edges = [];
  const seen = new Set();
  for await (const rows of readLinkWindows(call, name, { slug: target.slug, source_id: target.source_id, ...selectors }, signal)) {
    for (const row of rows) {
      const from = endpoint(row, 'from'), to = endpoint(row, 'to');
      if (!graphIdentity(from) || !graphIdentity(to) ||
          identity(outgoing ? from : to) !== identity(target) ||
          typeof row.link_type !== 'string' || typeof row.link_source !== 'string') {
        throw incomplete('GBrain returned an invalid or out-of-scope link.');
      }
      const edge = { from, to, type: row.link_type, source: row.link_source };
      const key = JSON.stringify(edge);
      // Different extraction origins can legitimately produce the same projected edge.
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push(edge);
    }
  }
  return edges;
}

export async function traverse(call, target, { depth, direction, linkType, descendants, signal, onBatch }) {
  const metadata = { body: 'none' };
  const root = await readExactPage(call, target, signal, metadata);
  if (descendants && root.type !== 'project') throw incomplete('Descendants require a project page.');
  const nodes = [];
  const visited = new Set([identity(target)]);
  const pageTypes = new Map([[identity(target), root.type]]);
  const queue = [{ ...target, depth: 0 }];
  const directions = direction === 'both' ? ['incoming', 'outgoing'] : [direction];
  for (let cursor = 0; cursor < queue.length;) {
    signal?.throwIfAborted();
    const level = queue[cursor].depth;
    if (level >= depth) break;
    const batch = [];
    while (batch.length < 6 && cursor < queue.length && queue[cursor].depth === level) batch.push(queue[cursor++]);
    const reads = batch.flatMap(current => directions.filter(side => !descendants || side !== 'incoming' ||
      pageTypes.get(identity(current)) === 'project').map(side => ({ current, side })));
    const windows = await mapLimited(reads, 6, ({ current, side }) => readEdges(call, current, side, signal));
    const candidates = [];
    const metadataReads = new Map();
    for (const [index, { current, side }] of reads.entries()) {
      const incoming = side === 'incoming';
      for (const edge of windows[index]) {
        if (linkType !== undefined && edge.type !== linkType) continue;
        const next = incoming ? edge.from : edge.to;
        const key = identity(next);
        if (visited.has(key)) continue;
        if (descendants) {
          const currentIsProject = pageTypes.get(identity(current)) === 'project';
          const provenance = edge.source === 'atom-provenance' || edge.type === 'atom-provenance';
          if (incoming ? edge.type !== '' : !currentIsProject && !provenance) continue;
          if (!pageTypes.has(key)) metadataReads.set(key, next);
          candidates.push({ next, key, edge, side, requiresAssociation: incoming || !provenance });
        } else {
          candidates.push({ next, key, edge, side, requiresAssociation: false });
        }
      }
    }
    await mapLimited([...metadataReads], 6, async ([key, next]) => {
      signal?.throwIfAborted();
      pageTypes.set(key, (await readExactPage(call, next, signal, metadata)).type);
    });
    const start = nodes.length;
    for (const { next, key, edge, side, requiresAssociation } of candidates) {
      if (visited.has(key) || (requiresAssociation && !['conversation', 'concept'].includes(pageTypes.get(key)))) continue;
      const node = { ...next, depth: level + 1, via: side, type: edge.type, source: edge.source };
      visited.add(key);
      queue.push(node);
      nodes.push(node);
    }
    if (nodes.length > start) onBatch?.(nodes.slice(start));
  }
  return { nodes };
}

export async function rankHubs(call, type) {
  const ranked = await call('rank_entities', { direction: 'both', limit: 50, types: [type ?? 'project'] }, { strict: true });
  if (!Array.isArray(ranked?.entities) || typeof ranked.coverage?.state !== 'string') {
    throw incomplete('GBrain did not return a ranked hub view with coverage.');
  }
  const entities = ranked.entities.map(row => {
    const { slug, source_id, title, type: pageType, inbound, outbound, neighbors } = row ?? {};
    if (!validIdentity(row) || typeof title !== 'string' || typeof pageType !== 'string' ||
        (type && type !== pageType) || ![inbound, outbound, neighbors].every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw incomplete('GBrain returned an invalid ranked hub.');
    }
    return { slug, source_id, title, type: pageType, inbound, outbound, neighbors };
  });
  return { entities, coverage: { state: ranked.coverage.state } };
}
