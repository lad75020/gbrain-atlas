// Public link reads omit held, deleted and private origins. Compare them with
// the stored selector in a read-only owner-local snapshot before and after the write.
import { SQL } from 'bun';
import { realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { from, to, type, source } = JSON.parse(await Bun.stdin.text());
const cli = await realpath(process.argv[2]);
const { loadConfig } = await import(pathToFileURL(join(dirname(cli), 'core/config.ts')).href);
const config = loadConfig();
if (config?.engine !== 'postgres' || !config.database_url) throw new Error('Stored link verification requires owner-local PostgreSQL');
const sql = new SQL(config.database_url, { max: 1, connectionTimeout: 4 });
try {
  const snapshot = await sql.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async tx => {
    await tx`SET LOCAL statement_timeout = '4s'`;
    // A role subject to RLS must fail instead of returning partial coverage.
    await tx`SET LOCAL row_security = off`;
    const [pair] = await tx`
      SELECT f.id::text AS from_id, t.id::text AS to_id
      FROM pages f CROSS JOIN pages t
      WHERE f.slug = ${from.slug} AND f.source_id = ${from.source_id} AND f.deleted_at IS NULL
        AND t.slug = ${to.slug} AND t.source_id = ${to.source_id} AND t.deleted_at IS NULL
    `;
    if (!pair) throw new Error('Stored endpoints unavailable');
    const rows = await tx`
      SELECT o.source_id AS origin_source_id, o.slug AS origin_slug, l.origin_field
      FROM links l LEFT JOIN pages o ON o.id = l.origin_page_id
      WHERE l.from_page_id = ${pair.from_id}::integer AND l.to_page_id = ${pair.to_id}::integer
        AND l.link_type = ${type} AND l.link_source IS NOT DISTINCT FROM ${source}
      LIMIT 1001
    `;
    // In the unmanaged path a manual delete also drops manual date statements
    // for the type. Refuse statements attributed to a different or unknown provenance.
    const [transitions] = await tx`
      SELECT EXISTS (
        SELECT 1 FROM link_transitions lt
        WHERE ${source} = 'manual' AND lt.producer = 'manual'
          AND lt.from_page_id = ${pair.from_id}::integer AND lt.to_page_id = ${pair.to_id}::integer
          AND lt.link_type = ${type} AND lt.link_source IS DISTINCT FROM 'manual'
      ) AS ambiguous_transitions
    `;
    return { ...pair, ...transitions, rows };
  });
  console.log(JSON.stringify(snapshot));
} finally {
  await sql.close();
}
