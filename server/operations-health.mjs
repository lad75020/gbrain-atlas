import { drainHealth, drainQuery } from './drain-health.mjs';
import { check, complete, count, isReport, timestamp, unknown, utcMidnight, withDeadline } from './health-values.mjs';

const schemaChecks = [
  'schema_version', 'schema_columns', 'timeline_dedup_index', 'pages_upsert_arbiter',
  'links_link_source_check', 'minions_migration', 'schema_pack_active',
  'schema_pack_consistency', 'schema_pack_source_drift',
];

function metric(value, label) {
  return count(value)
    ? check(value > 0 ? 'danger' : 'healthy', `${label}.`, { count: value })
    : unknown(`${label} unavailable.`);
}

function freshness(sync) {
  const unavailable = unknown('Source freshness unavailable.');
  if (!complete(sync) || !Array.isArray(sync.sources)) return unavailable;
  const counts = { fresh: 0, stale: 0, unknown: 0 };
  let checkoutCount = 0;
  let latest = null;
  for (const source of sync.sources) {
    if (!complete(source) || (source.local_path !== null &&
        (typeof source.local_path !== 'string' || source.local_path.trim() === '')) ||
        (source.sync_enabled !== undefined && typeof source.sync_enabled !== 'boolean')) return unavailable;
    if (source.local_path === null) continue;
    checkoutCount++;
    if (source.sync_enabled === false) continue;
    const time = timestamp(source.last_sync_at);
    if (time === null && source.last_sync_at !== null) return unavailable;
    switch (source.staleness_class) {
      case 'fresh':
        if (time === null) return unavailable;
        counts.fresh++;
        break;
      case 'stale':
      case 'severe':
        counts.stale++;
        break;
      case 'unknown':
        counts.unknown++;
        break;
      default: return unavailable;
    }
    if (time !== null && (latest === null || time > latest)) latest = time;
  }
  if (checkoutCount === 0) return check('inactive', 'No checked-out sources.', { noCheckout: true });
  if (counts.fresh + counts.stale + counts.unknown === 0) {
    return check('inactive', 'Sync is disabled for every checked-out source.');
  }
  return check(counts.stale ? 'danger' : counts.unknown ? 'unknown' : 'healthy',
    'Freshness of checked-out sources with sync enabled.', {
      counts, ...(latest === null ? {} : { at: new Date(latest).toISOString() }),
    });
}

export function doctorCheck(report, name) {
  if (!complete(report) || !Array.isArray(report.checks)) return null;
  const matches = report.checks.filter(row => row?.name === name);
  const [row] = matches;
  return matches.length === 1 && complete(row) && ['ok', 'warn', 'fail'].includes(row.status) &&
    !(typeof row.message === 'string' && /^(?:Could not |Skipped:)/i.test(row.message)) ? row : null;
}

export const atomBacklogDeadlineMs = 30_000;
export const atomBacklogChecks = { only: ['extract_atoms_backlog'] };

export function createAtomBacklog(call, { now = Date.now, deadlineMs = atomBacklogDeadlineMs } = {}) {
  let pending;
  let cached;
  return ({ fresh = false } = {}) => {
    if (pending) return pending;
    const started = now();
    if (!fresh && cached && started - cached.started < 5000) return Promise.resolve(cached.backlog);
    const signal = AbortSignal.timeout(deadlineMs);
    pending = withDeadline(() => call('run_doctor', atomBacklogChecks, { signal }), signal).then(report => {
      const row = doctorCheck(report, 'extract_atoms_backlog');
      const details = row?.details;
      const backlog = row?.status !== 'fail' && complete(details) && count(details.backlog) &&
        (details.backlog > 0 || row.status === 'ok') ? details.backlog : null;
      cached = { started: now(), backlog };
      return backlog;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

function schema(report) {
  const checks = schemaChecks.map(name => doctorCheck(report, name)).filter(Boolean);
  const warnings = checks.filter(row => row.status !== 'ok').length;
  if (warnings) return check('danger', 'Doctor reported schema warnings or failures.', { count: warnings });
  if (!doctorCheck(report, 'schema_version')) return unknown('Doctor schema checks unavailable.');
  return check('healthy', 'Available doctor schema checks passed.', { count: checks.length });
}

function migrations(value) {
  const validVersions = list => Array.isArray(list) && list.every(version =>
    typeof version === 'string' && /^v?\d+(?:\.\d+){1,3}(?:[-+][\w.-]+)?$/.test(version));
  if (!complete(value) || ![value.pending, value.partial, value.wedged].every(validVersions)) {
    return unknown('Migration ledger status unavailable.');
  }
  const counts = { pending: value.pending.length, partial: value.partial.length, wedged: value.wedged.length };
  return check(counts.pending || counts.partial || counts.wedged ? 'danger' : 'healthy',
    'Migration ledger status.', { counts });
}

export function flags(value) {
  if (!isReport(value) || !count(value.count) || value.count > 1 || typeof value.truncated !== 'boolean' ||
      (value.has_more !== undefined && typeof value.has_more !== 'boolean')) {
    return unknown('Flagged and quarantined page counts unavailable.');
  }
  const lowerBound = value.truncated || value.has_more === true || value.count === 1;
  if (lowerBound && value.count === 0) return unknown('Flagged and quarantined page scan incomplete.');
  return check(value.count ? 'danger' : 'healthy', 'Flagged or quarantined pages.', { count: value.count, lowerBound });
}

function queueHealth(value) {
  if (!complete(value) || typeof value.wedged !== 'boolean' || value.private_queue === true) {
    return unknown('Default job queue wedge status unavailable.');
  }
  const { waiting, active, stalled } = value.queue_health ?? {};
  const facts = [waiting, active, stalled].every(count) ? { counts: { waiting, active, stalled } } : {};
  if (value.wedged) return check('danger', 'The default job queue is wedged.', facts);
  if (facts.counts && stalled > 0) return check('danger', 'Stalled jobs reported across queues.', facts);
  return check(facts.counts && (waiting || active) ? 'active' : 'healthy',
    'No wedge reported for the default job queue.', facts);
}

function linkLag(row) {
  const details = row?.details;
  if (complete(details) && count(details.stale) &&
      (details.total === undefined || (count(details.total) && details.total >= details.stale))) {
    return check(row.status !== 'ok' ? 'danger' : details.stale > 0 ? 'active' : 'healthy',
      'Pages due for link extraction.', { count: details.stale });
  }
  if (row?.status === 'ok' && details === undefined && typeof row.message === 'string' &&
      /^Extraction lag not applicable \((?:no pages|\d+ pages — too few to assess)\)$/.test(row.message)) {
    return check('inactive', 'Link extraction lag is not assessed for this page count.');
  }
  return unknown('Link extraction lag unavailable.');
}

function hasUnknown(value) {
  if (isReport(value)) return value.state === 'unknown' || Object.values(value).some(hasUnknown);
  return false;
}

export function createOperationsHealth(call, { now = Date.now, budget, deadlineMs = 35_000, dismissedExtractionAt } = {}) {
  let cached;
  let pending;
  async function collect() {
    const signal = AbortSignal.timeout(deadlineMs);
    const read = (tool, args = {}) => withDeadline(() => call(tool, args, { signal }), signal);
    const [identity, health, status, doctor, queue, jobs, quarantine] = await Promise.all([
      read('get_brain_identity'), read('get_health'), read('get_status_snapshot'), read('run_doctor'),
      read('get_job_stats'), read('list_jobs', drainQuery), read('quarantine_list', { include_flagged: true, limit: 1 }),
    ]);
    const time = now();
    const engine = complete(identity) ? identity.engine : null;
    const sync = complete(status) && complete(status.sync) ? status.sync : null;
    const { noCheckout, ...syncFreshness } = freshness(sync);
    const backlog = doctorCheck(doctor, 'extract_atoms_backlog');
    const { drain, extractionFailures } = drainHealth(jobs, backlog, engine, noCheckout, time, budget);
    const counters = complete(health) ? health : null;
    const connection = doctorCheck(doctor, 'connection');
    const diagnosticsUnavailable = [identity, health, status, doctor, queue, jobs, quarantine].every(value => value == null);
    return {
      checkedAt: new Date(time).toISOString(),
      engine: connection?.status === 'fail' ? check('danger', 'GBrain Doctor reported a database connection failure.')
        : engine === 'postgres' ? check('healthy', 'PostgreSQL connection confirmed.')
        : engine === 'pglite' ? check('healthy', 'PGlite connection confirmed.')
          : diagnosticsUnavailable ? check('danger', 'Atlas could not reach GBrain diagnostics. Check the MCP connection.')
          : unknown('GBrain engine identity unavailable.'),
      sync: {
        freshness: syncFreshness,
        failures: metric(sync?.unacknowledged_failures, 'Unacknowledged sync failures'),
      },
      queue: queueHealth(queue),
      drain,
      pages: {
        stale: metric(counters?.stale_pages, 'Pages with stale link or timeline extraction'),
        embeddings: metric(counters?.missing_embeddings, 'Missing embeddings'),
        linkLag: linkLag(doctorCheck(doctor, 'links_extraction_lag')),
        flagged: flags(quarantine),
        extractionFailures: extractionFailures.state === 'danger' && extractionFailures.at === dismissedExtractionAt && dismissedExtractionAt !== undefined
          ? check('inactive', 'Historical extraction warning dismissed in Atlas.', { at: dismissedExtractionAt })
          : extractionFailures,
      },
      schema: { checks: schema(doctor), migrations: migrations(counters?.migrations) },
    };
  }
  function operationsHealth() {
    const started = now();
    if (cached && started < cached.until) return Promise.resolve(cached.report);
    pending ??= refresh(started);
    return pending;
  }
  function refresh(started) {
    const request = collect().then(report => {
      const completed = now();
      const until = Math.min(
        hasUnknown(report) ? completed + 10000 : started + 60000,
        utcMidnight(started) + 86400000,
      );
      if (pending === request) cached = { report, until };
      return report;
    }).finally(() => { if (pending === request) pending = undefined; });
    return request;
  }
  operationsHealth.invalidate = () => {
    cached = undefined;
    pending = undefined;
  };
  return operationsHealth;
}
