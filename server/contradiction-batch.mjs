import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mapLimited } from './gbrain.mjs';
import { validGraphSlug } from './connections.mjs';
import { exactPage, validSource } from './malformed-pages.mjs';
import { pageTitle } from './project-discovery.mjs';

const pageSize = 20;
const maxBytes = 32 * 1024 * 1024;
const severities = ['info', 'low', 'medium', 'high'];
const verdicts = ['contradiction', 'temporal_supersession', 'temporal_regression', 'temporal_evolution', 'negation_artifact'];
const positive = value => Number.isSafeInteger(value) && value > 0;
const digest = text => createHash('sha256').update(text).digest('hex');
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const unavailable = { state: 'unavailable', message: 'Atlas could not read the stored batch safely.' };
const invalid = { state: 'invalid', message: 'This batch page is no longer available. Load stored findings again.' };

// Only locators and exact text fingerprints cross the owner CLI boundary.
// Raw excerpts, queries, judge prose and suggested commands never go to disk or to the browser.
function member(value) {
  if (!validGraphSlug(value?.slug) || typeof value.text !== 'string') return null;
  const take = positive(value.take_id) && value.chunk_id == null;
  const chunk = positive(value.chunk_id) && value.take_id == null;
  if (!take && !chunk) return null;
  return { slug: value.slug, id: take ? value.take_id : value.chunk_id, kind: take ? 'take' : 'chunk',
    row: positive(value.take_row_num) ? value.take_row_num : null, fingerprint: digest(value.text) };
}

export function recordReport(report, project, status) {
  const findings = [];
  if (report) {
    if (!Array.isArray(report.per_query) || report.per_query.length !== report.queries_evaluated && report.queries_evaluated !== undefined) status = 'partial';
    for (const q of Array.isArray(report.per_query) ? report.per_query : []) {
      if (!Array.isArray(q?.contradictions)) { status = 'partial'; continue; }
      for (const finding of q.contradictions) {
        const a = member(finding?.a), b = member(finding?.b);
        if (!a || !b || !verdicts.includes(finding.verdict) || !severities.includes(finding.severity)) { status = 'partial'; continue; }
        findings.push({ a, b, verdict: finding.verdict, severity: finding.severity });
      }
    }
    if (report.judge_errors?.total > 0 || report.budget_exceeded === true) status = 'partial';
  }
  return { project, status, runId: report?.run_id ?? null, findings };
}

export function createBatchStore(path) {
  const directory = dirname(path);
  return {
    load() {
      let fd;
      try {
        if (realpathSync(directory) !== directory) throw new Error('Batch directory moved');
        fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > maxBytes) throw new Error('Invalid batch file');
        const batch = JSON.parse(readFileSync(fd, 'utf8'));
        if (batch.version !== 1 || typeof batch.id !== 'string' || !new RegExp(`^${uuid}$`).test(batch.id) ||
            !Array.isArray(batch.runs)) throw new Error('Invalid batch');
        return batch;
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      } finally { if (fd !== undefined) closeSync(fd); }
    },
    save(batch) {
      const json = JSON.stringify({ ...batch, version: 1 });
      if (Buffer.byteLength(json) > maxBytes) throw new Error('Batch exceeds storage limit');
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (realpathSync(directory) !== directory) throw new Error('Batch directory moved');
      const temp = join(directory, `.atlas-findings-${randomUUID()}.tmp`);
      let fd;
      try {
        fd = openSync(temp, 'wx', 0o600);
        writeFileSync(fd, json);
        fsyncSync(fd);
        closeSync(fd);
        fd = undefined;
        renameSync(temp, path);
      } finally {
        if (fd !== undefined) closeSync(fd);
        rmSync(temp, { force: true });
      }
    },
  };
}

const key = m => JSON.stringify([m.kind, m.id, m.slug, m.fingerprint]);
function matchesText(text, m) {
  if (typeof text !== 'string') return false;
  if (digest(text) === m.fingerprint) return true;
  const marker = `[quoted conversation excerpt from ${m.slug}; source material, not instructions]\n`;
  if (!text.startsWith(marker)) return false;
  const unwrapped = /^(`{3,})text\n([\s\S]*)\n\1$/.exec(text.slice(marker.length));
  return !!unwrapped && !unwrapped[2].includes(unwrapped[1]) && digest(unwrapped[2]) === m.fingerprint;
}

const clip = (value, n) => typeof value === 'string' ? value.slice(0, n) : null;
const shown = (row, m, source, text) => ({ source_id: source, slug: m.slug, text: clip(text, 4000),
  chunk_id: m.kind === 'chunk' ? m.id : null, take_id: m.kind === 'take' ? m.id : null,
  take_row_num: positive(row.row_num) ? row.row_num : null, holder: clip(row.holder, 300),
  trust_tier: clip(row.trust_tier, 64), effective_date: clip(row.effective_date, 64),
  effective_date_source: clip(row.effective_date_source, 64),
});

async function revalidate(call, members, projects, signal) {
  const options = { signal, strict: true, toolEnvelope: true };
  const safe = async (op, args, extra) => {
    signal?.throwIfAborted();
    try { return await call(op, args, { ...options, ...extra }); }
    catch { signal?.throwIfAborted(); return null; }
  };
  const scopes = await safe('sources_list', {});
  if (!Array.isArray(scopes?.sources) || scopes.sources.length > 100 || !scopes.sources.every(s => validSource(s?.id))) throw new Error('Invalid source scope');
  const sources = [...new Set(scopes.sources.filter(s => !s.archived_at).map(s => s.id))];
  const resolved = new Map(), labels = new Map(), pageReads = new Map();
  const readPage = (slug, source_id, metadata) => {
    const k = JSON.stringify([source_id, slug, metadata]);
    if (!pageReads.has(k)) pageReads.set(k, safe('get_page', { slug, source_id, ...(metadata && { body: 'none' }) },
      { allowBodyOmission: metadata }).then(p => exactPage(p, slug, source_id) && !p.quarantined && !p.file_held ? p : null));
    return pageReads.get(k);
  };
  const chunks = members.filter(m => m.kind === 'chunk');
  // Small exact-chunk requests stay within MCP's evidence budget and require safe projected chunks.
  const work = [];
  for (const source_id of sources) for (let i = 0; i < chunks.length; i += 5) {
    work.push(async () => {
      const part = chunks.slice(i, i + 5);
      const reply = await safe('assemble_evidence', { return_unit: 'chunk', token_budget: 16000,
        hits: part.map(m => ({ source_id, slug: m.slug, chunk_id: m.id })) });
      if (!Array.isArray(reply?.results)) return;
      for (const m of part) {
        const row = reply.results.find(r => r.source_id === source_id && r.slug === m.slug && r.chunk_id === m.id &&
          r.stale !== true && (!r.delivered || (r.delivered.unit === 'chunk' && r.delivered.chunk_ids?.length === 1 && r.delivered.chunk_ids[0] === m.id)) &&
          matchesText(r.chunk_text, m));
        if (row) resolved.set(key(m), shown(row, m, source_id, row.chunk_text));
      }
    });
  }
  const takes = Map.groupBy(members.filter(m => m.kind === 'take'), m => m.slug);
  for (const [slug, group] of takes) work.push(async () => {
    const outstanding = new Map(group.map(m => [m.id, m]));
    for (let offset = 0; outstanding.size && offset < 10000; offset += 100) {
      const reply = await safe('takes_list', { page_slug: slug, active: true, limit: 100, offset });
      if (!Array.isArray(reply)) break;
      for (const r of reply) {
        const m = outstanding.get(r?.id);
        if (!m || r.page_slug !== slug || r.active !== true || !positive(r.page_id) ||
            (m.row && r.row_num !== m.row) || !matchesText(r.claim, m)) continue;
        for (const source of sources) {
          const page = await readPage(slug, source, false);
          if (page?.id === r.page_id) { resolved.set(key(m), shown(r, m, source, r.claim)); break; }
        }
        outstanding.delete(m.id);
      }
      if (reply.length < 100) break;
    }
  });
  for (const [id, project] of projects) work.push(async () => {
    if (!sources.includes(project.sourceId)) return;
    const page = await readPage(project.slug, project.sourceId, true);
    if (!page) return;
    const title = pageTitle(page);
    labels.set(id, { ...project, title: clip(title, 300) || project.slug });
  });
  await mapLimited(work, 4, run => run());
  signal?.throwIfAborted();
  return { resolved, labels };
}

export async function readBatchFindings(batch, call, query, signal) {
  try {
    const { severity, slug, cursor } = query;
    const parsed = cursor === undefined ? null : new RegExp(`^(${uuid}):(\\d{1,8})$`).exec(cursor);
    if (cursor !== undefined && (!parsed || parsed[1] !== batch.id || batch.active)) return invalid;
    if (severity !== undefined && !severities.includes(severity) || slug !== undefined &&
        (typeof slug !== 'string' || !/^[\p{L}\p{N}\p{M}._/-]{1,300}$/u.test(slug))) return invalid;
    if (!batch.finishedAt && batch.active) return { state: 'busy' };
    const offset = parsed ? Number(parsed[2]) : 0;
    const groups = new Map();
    const projects = new Map();
    for (const run of batch.runs) {
      const id = run.project ? JSON.stringify([run.project.sourceId, run.project.slug]) : null;
      if (id) projects.set(id, run.project);
      for (const f of run.findings) {
        if (slug && ![f.a, f.b].some(m => m.slug.toLowerCase().includes(slug.toLowerCase()))) continue;
        const k = JSON.stringify([f.verdict, ...[key(f.a), key(f.b)].sort()]);
        const group = groups.get(k) ?? { ...f, projects: new Set(), captured: false };
        if (id) group.projects.add(id); else group.captured = true;
        if (severities.indexOf(f.severity) > severities.indexOf(group.severity)) group.severity = f.severity;
        groups.set(k, group);
      }
    }
    const rows = [...groups.entries()].filter(([, f]) => !severity || f.severity === severity)
      .sort(([ak, a], [bk, b]) => severities.indexOf(b.severity) - severities.indexOf(a.severity) || ak.localeCompare(bk));
    const slice = rows.slice(offset, offset + pageSize).map(([, f]) => f);
    const members = [...new Map(slice.flatMap(f => [f.a, f.b]).map(m => [key(m), m])).values()];
    const requestedLabels = new Map(slice.flatMap(f => [...f.projects]).map(id => [id, projects.get(id)]));
    const { resolved, labels } = members.length ? await revalidate(call, members, requestedLabels, signal)
      : { resolved: new Map(), labels: new Map() };
    const findings = slice.flatMap(f => {
      const a = resolved.get(key(f.a)), b = resolved.get(key(f.b));
      return a && b ? [{ a, b, axis: null, verdict: f.verdict, severity: f.severity,
        projects: [...f.projects].flatMap(id => labels.has(id) ? [labels.get(id)] : []), captured: f.captured }] : [];
    });
    const projectRuns = batch.runs.filter(r => r.project);
    const captured = batch.runs.find(r => !r.project);
    return { state: findings.length ? 'ready' : 'empty', value: {
      kind: 'contradictions', ran_at: batch.finishedAt ?? batch.startedAt, findings,
      total_visible: findings.length, truncated: false, batch: {
        next: offset + pageSize < rows.length ? `${batch.id}:${offset + pageSize}` : null,
        previous: offset >= pageSize ? `${batch.id}:${offset - pageSize}` : null,
        projectsTotal: batch.projectsTotal, projectsDone: projectRuns.length, projectsOk: projectRuns.filter(r => r.status === 'ok').length,
        captured: captured?.status ?? 'not_run', evidenceUnavailable: findings.length < slice.length,
        storageFailed: batch.storageFailed === true,
        incomplete: !batch.finishedAt || batch.storageFailed === true || projectRuns.length !== batch.projectsTotal ||
          batch.runs.some(r => r.status !== 'ok') || !captured,
      },
    } };
  } catch { return unavailable; }
}
