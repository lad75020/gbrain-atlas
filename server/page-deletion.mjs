import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { gbrainPath, mapLimited } from './gbrain.mjs';
import { identity, validGraphSlug } from './connections.mjs';
import { validSource } from './malformed-pages.mjs';

const limit = 100;
const maxPages = 250;
const maxLinkWindows = 10;
const revisionOK = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
export const matchesDeleteTarget = (page, target) => page?.slug === target.slug &&
  page.source_id === target.source_id && !page.resolved_slug;
const active = (page, target) => matchesDeleteTarget(page, target) && !page.deleted_at &&
  !page.error && !page.quarantined && revisionOK(page.revision);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// A scoped MCP link listing can silently omit private or cross-source edges.
// Use the configured owner-local CLI for read-only relationship checks. Never
// expose its hidden endpoints or use it to perform a delete.
export function localDeletionRead(cli) {
  if (typeof cli !== 'string' || !isAbsolute(cli)) return null;
  const execute = promisify(execFile);
  return async (op, args, signal) => {
    if (!['get_page', 'get_links', 'get_backlinks'].includes(op)) throw new Error('Unsupported deletion check');
    const { stdout } = await execute(cli, ['call', op, JSON.stringify(args), '--json'], {
      env: { ...process.env, PATH: gbrainPath }, signal, timeout: 8000, maxBuffer: 512 * 1024,
    });
    return JSON.parse(stdout);
  };
}

function same(a, b) { return a.slug === b.slug && a.source_id === b.source_id; }

async function links(read, page, signal) {
  const windows = await Promise.all(['get_links', 'get_backlinks'].map(async (op, i) => {
    const edges = [];
    const cursors = new Set();
    let cursor;
    do {
      signal?.throwIfAborted();
      const rows = await read(op, { slug: page.slug, source_id: page.source_id, limit, status: 'live', ...(cursor && { cursor }) }, signal);
      if (!Array.isArray(rows) || rows.length > limit) throw new Error('Incomplete link listing');
      const next = rows.at(-1)?.next_cursor;
      cursor = undefined;
      for (const [index, row] of rows.entries()) {
        if (row?.truncated || row?.has_more || row?.next_cursor != null) {
          if (index !== rows.length - 1 || typeof next !== 'string' || !next || cursors.has(next) ||
              cursors.size >= maxLinkWindows - 1) throw new Error('Incomplete link listing');
          cursors.add(next);
          cursor = next;
        }
        const from = { slug: row?.from_slug, source_id: row?.from_source_id };
        const to = { slug: row?.to_slug, source_id: row?.to_source_id };
        if (![from, to].every(x => validGraphSlug(x.slug) && validSource(x.source_id)) || !same(i === 0 ? from : to, page)) {
          throw new Error('Unverified link endpoint');
        }
        const peer = i === 0 ? to : from;
        if (!same(peer, page)) edges.push({ peer, outgoing: i === 0,
          provenance: row.link_type === 'atom-provenance' || row.link_source === 'atom-provenance' });
      }
      if (rows.length === limit && !cursor) throw new Error('Incomplete link listing');
      if (!rows.length && cursors.size) throw new Error('Link listing changed during verification');
    } while (cursor);
    return edges;
  }));
  return windows.flat();
}

async function checkedPage(call, read, target, signal) {
  const args = { slug: target.slug, source_id: target.source_id, body: 'none' };
  const visible = await call('get_page', args, { signal, allowBodyOmission: true, toolEnvelope: true });
  if (visible?.error === 'page_not_found') return null;
  if (!active(visible, target)) throw new Error('Unverified page');
  const local = await read('get_page', args, signal);
  if (!active(local, target) || local.revision !== visible.revision || local.type !== visible.type ||
      (local.id != null && visible.id != null && local.id !== visible.id)) throw new Error('Unverified brain or revision');
  return visible;
}

const association = type => type === 'conversation' || type === 'concept';

// Project associations may point in either direction. Provenance normally
// points from origin to derivative; atom ↔ origin links may appear both ways.
function relation(current, other, edge) {
  if (current === 'project' && association(other)) return 'child';
  if (other === 'project' && association(current)) return 'parent';
  if (!edge.provenance || current === 'project' || other === 'project') return null;
  if (current !== 'atom' && other === 'atom') return 'child';
  if (other !== 'atom' && current === 'atom') return 'parent';
  return edge.outgoing ? 'child' : 'parent';
}

function graphReader(read, signal) {
  const types = new Map();
  const windows = new Map();
  async function type(target) {
    const key = identity(target);
    if (!types.has(key)) {
      if (types.size >= 4 * maxPages) throw new Error('Too many pages to verify');
      types.set(key, read('get_page', { ...target, body: 'none' }, signal).then(page => {
        if (!active(page, target)) throw new Error('Unverified related page');
        return page.type;
      }));
    }
    return types.get(key);
  }
  return async (target, fresh = false) => {
    const key = identity(target);
    if (fresh || !windows.has(key)) windows.set(key, links(read, target, signal));
    const [pageType, edges] = await Promise.all([type(target), windows.get(key)]);
    const neighbors = new Map(), parents = new Map(), children = new Map();
    await mapLimited(edges, 4, async edge => {
      const peerKey = identity(edge.peer);
      neighbors.set(peerKey, edge.peer);
      const role = relation(pageType, await type(edge.peer), edge);
      if (role === 'parent') parents.set(peerKey, edge.peer);
      if (role === 'child') children.set(peerKey, edge.peer);
    });
    return { neighbors, parents, children };
  };
}

export async function deletionPlan(call, read, root, revision, signal) {
  if (!read) throw new Error('Full link verification unavailable');
  const main = await checkedPage(call, read, root, signal);
  if (main?.revision !== revision) throw new Error('Page changed');
  const readGraph = graphReader(read, signal);
  const children = [];
  const visited = new Set([identity(root)]);
  let frontier = [root];
  for (let depth = 1; frontier.length; depth++) {
    const level = await mapLimited(frontier, 3, async parent => {
      const parentKey = identity(parent);
      const edges = await readGraph(parent);
      const candidates = depth === 1 ? edges.neighbors : edges.children;
      const rows = await mapLimited([...candidates], 3, async ([key, target]) => {
        if (visited.has(key) || target.source_id !== root.source_id) return null;
        const owned = edges.children.has(key);
        if (!owned && (depth !== 1 || edges.parents.has(key))) return null;
        const child = await checkedPage(call, read, target, signal);
        if (!child || (!owned && child.type === 'project')) return null;
        const childGraph = await readGraph(target);
        if (!isExclusive(childGraph, parentKey, owned)) return null;
        return { ...target, title: typeof child.title === 'string' ? child.title.slice(0, 250) : target.slug,
          revision: child.revision, parent: { slug: parent.slug, source_id: parent.source_id }, depth, owned };
      });
      return rows.filter(Boolean);
    });
    frontier = [];
    for (const child of level.flat().sort((a, b) => a.slug.localeCompare(b.slug))) {
      const key = identity(child);
      if (visited.has(key)) continue;
      if (children.length >= maxPages) throw new Error('Too many descendants to review safely');
      visited.add(key);
      children.push(child);
      if (child.owned) frontier.push(child);
    }
  }
  return {
    children,
    confirmation: digest([identity(root), revision, children.map(child =>
      [identity(child), child.revision, identity(child.parent), child.owned])]),
  };
}

function isExclusive(graph, parentKey, owned) {
  return owned ? graph.parents.size === 1 && graph.parents.has(parentKey) :
    graph.parents.size === 0 && graph.neighbors.size === 1 && graph.neighbors.has(parentKey);
}

export async function softDeletePage(call, target, revision, options) {
  const receipt = await call('delete_page', { ...target, expected_revision: revision, purge: false, request_id: randomUUID() }, options);
  if (receipt?.error) throw new Error('GBrain refused the deletion');
  const after = await call('get_page', { ...target, include_deleted: true, ...(options && { body: 'none' }) }, options);
  if (!matchesDeleteTarget(after, target) || !after.deleted_at) throw new Error('GBrain deletion could not be verified');
}

export async function deleteExclusivePages(call, read, root, revision, confirmation, signal) {
  const plan = await deletionPlan(call, read, root, revision, signal);
  if (plan.confirmation !== confirmation || !plan.children.length) return null;
  const deleted = [];
  const rpc = { signal, allowBodyOmission: true };
  const byKey = new Map(plan.children.map(row => [identity(row), row]));
  const readGraph = graphReader(read, signal);
  const unchanged = async target => {
    const page = await read('get_page', { slug: target.slug, source_id: target.source_id, body: 'none' }, signal);
    return active(page, target) && page.revision === target.revision;
  };
  for (const child of [...plan.children].sort((a, b) => b.depth - a.depth || a.slug.localeCompare(b.slug))) {
    const target = { slug: child.slug, source_id: child.source_id };
    try {
      if (!await unchanged({ ...root, revision })) return { deleted, state: 'changed' };
      for (let step = child; step; step = byKey.get(identity(step.parent))) {
        const [current, graph] = await Promise.all([unchanged(step), readGraph(step, true)]);
        if (!current || !isExclusive(graph, identity(step.parent), step.owned)) return { deleted, state: 'changed' };
      }
      // Revision CAS and a fresh edge read reduce races, but GBrain has no atomic
      // link predicate on delete_page. Stop on any changed or uncertain result.
      await softDeletePage(call, target, child.revision, rpc);
      deleted.push({ slug: child.slug, sourceId: child.source_id });
    } catch { return { deleted, state: 'unverified' }; }
  }
  try {
    await softDeletePage(call, root, revision, rpc);
    deleted.push({ slug: root.slug, sourceId: root.source_id });
    return { deleted, state: 'deleted' };
  } catch { return { deleted, state: 'unverified' }; }
}
