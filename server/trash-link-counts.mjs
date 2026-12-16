// Owner-local, read-only helper launched by Atlas with a bounded batch of
// tombstones already returned by GBrain. Public graph APIs hide deleted endpoints.
import { SQL } from 'bun';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const review = process.argv[3] === 'review';
const targets = review ? null : JSON.parse(await Bun.stdin.text());
if (!review && (!Array.isArray(targets) || targets.length > 1000)) throw new Error('Invalid Trash count batch');
const cli = await realpath(process.argv[2]);
const { loadConfig } = await import(pathToFileURL(join(dirname(cli), 'core/config.ts')).href);
const config = loadConfig();
if (config?.engine !== 'postgres' || !config.database_url) throw new Error('Trash counts require owner-local PostgreSQL');
const sql = new SQL(config.database_url, { max: 1, connectionTimeout: 4 });
try {
  const rows = await sql.begin('READ ONLY', async tx => {
    if (review) {
      await tx`SET LOCAL statement_timeout = '50s'`;
      return tx.unsafe(await readFile(new URL('./trash-project-review.sql', import.meta.url), 'utf8'));
    }
    await tx`SET LOCAL statement_timeout = '4s'`;
    return tx`
      SELECT target.ordinal, (
        SELECT count(*)::int FROM links l
        WHERE l.from_page_id = p.id OR l.to_page_id = p.id
      ) AS count
      FROM jsonb_to_recordset(${JSON.stringify(targets)}::text::jsonb)
        AS target(ordinal int, slug text, source text, deleted timestamptz)
      JOIN pages p ON p.slug = target.slug AND p.source_id = target.source
        AND p.deleted_at >= target.deleted AND p.deleted_at < target.deleted + interval '1 millisecond'
    `;
  });
  console.log(JSON.stringify(review ? rows[0] : rows));
} finally {
  await sql.close();
}
