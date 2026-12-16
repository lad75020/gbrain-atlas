import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gbrainPath } from './gbrain.mjs';
import { validSlug, validSource } from './malformed-pages.mjs';

export const trashPageSize = 100;
export const matchesPage = (page, slug, sourceId) => page?.slug === slug &&
  page.source_id === sourceId && !page.resolved_slug && !page.error;
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function localTrashLinkCounts(cli) {
  if (typeof cli !== 'string' || !isAbsolute(cli)) return null;
  const helper = fileURLToPath(new URL('./trash-link-counts.mjs', import.meta.url));
  const execute = promisify(execFile);
  return async (targets, signal) => {
    const processResult = execute('bun', [helper, cli], {
      env: { ...process.env, PATH: gbrainPath }, signal, timeout: 6000, maxBuffer: 128 * 1024,
    });
    processResult.child.stdin.on('error', () => {});
    processResult.child.stdin.end(JSON.stringify(targets));
    const { stdout } = await processResult;
    return JSON.parse(stdout);
  };
}

export function localTrashReview(cli) {
  if (typeof cli !== 'string' || !isAbsolute(cli)) return null;
  const helper = fileURLToPath(new URL('./trash-link-counts.mjs', import.meta.url));
  const execute = promisify(execFile);
  return async signal => {
    const { stdout } = await execute('bun', [helper, cli, 'review'], {
      env: { ...process.env, PATH: gbrainPath }, signal, timeout: 55_000, maxBuffer: 2 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  };
}

export async function addTrashLinkCounts(items, read, signal) {
  if (!items.length || !read) return;
  try {
    const targets = items.map(({ slug, sourceId, deletedAt }, ordinal) => ({
      ordinal, slug, source: sourceId, deleted: new Date(deletedAt).toISOString(),
    }));
    const rows = await read(targets, signal);
    if (!Array.isArray(rows) || rows.length > items.length) return;
    const counts = new Map();
    for (const { ordinal, count } of rows) {
      if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal >= items.length ||
          counts.has(ordinal) || !Number.isSafeInteger(count) || count < 0) return;
      counts.set(ordinal, count);
    }
    for (const [ordinal, count] of counts) items[ordinal].linkCount = count;
  } catch {
    // Missing or unavailable is not zero, and must not hide recoverable pages.
  }
}

export async function listTrash(call, offset, { maxWindows = 200, signal } = {}) {
  const items = new Map();
  const deadline = performance.now() + 30_000;
  let nextOffset = offset;
  // Deletion does not advance updated_at. Scan deterministically by identity
  // so edits don't move rows between windows, then rank the actual tombstones.
  for (let window = 0; window < maxWindows && items.size < 900 && performance.now() < deadline; window++) {
    signal?.throwIfAborted();
    const rows = await call('list_pages', { include_deleted: true, source_id: '__all__', sort: 'slug', limit: trashPageSize, offset: nextOffset });
    if (!Array.isArray(rows) || rows.length > trashPageSize) throw new Error('Invalid trash listing');
    for (const row of rows) {
      if (!timestamp(row?.deleted_at) || !validSlug(row.slug) || !validSource(row.source_id)) continue;
      items.set(`${row.source_id}:${row.slug}`, {
        slug: row.slug, sourceId: row.source_id, title: typeof row.title === 'string' ? row.title.slice(0, 300) : row.slug, deletedAt: row.deleted_at,
      });
    }
    if (rows.length < trashPageSize) { nextOffset = null; break; }
    nextOffset += rows.length;
  }
  return { items: [...items.values()].sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt)), nextOffset };
}

export async function pageHistory(call, page) {
  const limit = 20;
  const rows = await call('get_versions', { slug: page.slug, limit });
  if (!Array.isArray(rows) || rows.length > limit) throw new Error('Invalid page history');
  const id = String(page.id);
  if (!/^[1-9]\d*$/.test(id)) throw new Error('Exact page ID is unavailable');
  const matching = rows.filter(row => String(row?.page_id) === id);
  if (matching.some(row => !timestamp(row.snapshot_at))) throw new Error('Invalid page history row');
  return {
    partial: rows.length === limit || rows.length !== matching.length,
    versions: matching.map(row => ({
      at: row.snapshot_at, title: typeof row.title === 'string' ? row.title : page.slug,
      reason: typeof row.replaced_because === 'string' ? row.replaced_because : null,
    })),
  };
}
