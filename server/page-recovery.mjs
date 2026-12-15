import { validSlug, validSource } from './malformed-pages.mjs';

export const trashPageSize = 100;
export const matchesPage = (page, slug, sourceId) => page?.slug === slug &&
  page.source_id === sourceId && !page.resolved_slug && !page.error;
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

export async function listTrash(call, offset) {
  const rows = await call('list_pages', { include_deleted: true, source_id: '__all__', sort: 'updated_desc', limit: trashPageSize, offset });
  if (!Array.isArray(rows) || rows.length > trashPageSize) throw new Error('Invalid trash listing');
  return {
    items: rows.filter(row => timestamp(row?.deleted_at) && validSlug(row.slug) && validSource(row.source_id)).map(row => ({
      slug: row.slug, sourceId: row.source_id, title: typeof row.title === 'string' ? row.title : row.slug, deletedAt: row.deleted_at,
    })),
    nextOffset: rows.length === trashPageSize ? offset + rows.length : null,
  };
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
