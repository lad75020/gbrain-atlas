import { check, complete, count, timestamp, unknown, utcMidnight, withDeadline } from './health-values.mjs';

export const drainName = 'extract-atoms-drain';
export const atlasAutoDrainKeyPrefix = 'atlas-atom-';
export const pendingDrainStates = ['waiting', 'active', 'delayed', 'waiting-children', 'paused'];
const defaultBudget = 2;
const jobStates = {
  waiting: ['active', 'Waiting'], active: ['active', 'Running'], delayed: ['active', 'Delayed'],
  'waiting-children': ['active', 'Waiting for child jobs'], completed: ['healthy', 'Completed'],
  failed: ['danger', 'Failed'], dead: ['danger', 'Dead-lettered'], cancelled: ['inactive', 'Cancelled'],
  paused: ['inactive', 'Paused'],
};
export const drainQuery = { name: drainName, limit: 100 };

export function drainJobs(value, limit = drainQuery.limit) {
  if (!Array.isArray(value) || value.length > limit) return null;
  const ids = new Set();
  const jobs = [];
  for (const [index, raw] of value.entries()) {
    let job = raw;
    // GBrain 0.60.850 attaches the continuation to the last job, not the array.
    // Keep accepting only a full window: budgetCheck counts it as a lower bound
    // when it doesn't reach yesterday, and a pending-state hit is already enough.
    if (index === limit - 1 && raw?.truncated === true &&
        typeof raw.next_cursor === 'string' && /^\d+:\d+$/.test(raw.next_cursor)) {
      const { truncated, next_cursor, ...row } = raw;
      job = row;
    }
    const time = timestamp(job?.created_at);
    if (!complete(job) || job.name !== drainName || time === null ||
        !count(job.id) || job.id === 0 || ids.has(job.id)) return null;
    ids.add(job.id);
    jobs.push({ job, time });
  }
  return jobs.sort((a, b) => b.time - a.time || b.job.id - a.job.id);
}

export function dailyBudget(setting) {
  if (setting === undefined || setting === '') {
    return { cap: Math.floor(defaultBudget / 0.30), basis: 'documented $2 default cap' };
  }
  const usd = Number(setting);
  const cap = Math.floor(usd / 0.30);
  return /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(setting) && count(cap)
    ? { cap, basis: 'operator-supplied cap' }
    : { cap: null, basis: null };
}

export function budgetCheck(jobs, now, cap, basis) {
  if (cap === null) return unknown('Atlas daily drain budget setting is invalid.');
  if (!jobs) return check('unknown', `Daily submissions unavailable. Comparison uses the ${basis}.`, { cap });
  const submitted = jobs.filter(({ time }) => time >= utcMidnight(now)).length;
  // Upstream sorts newest first. Even a full window covers this UTC day if
  // its oldest record is from an earlier day.
  const lowerBound = jobs.length === drainQuery.limit && submitted === jobs.length;
  const facts = { count: submitted, cap, lowerBound };
  if (cap === 0) return check('inactive', `The ${basis} allows zero automatic submissions.`, facts);
  return submitted >= cap
    ? check('danger', `Daily submissions reached the ${basis}.`, facts)
    : check(lowerBound ? 'unknown' : 'healthy', lowerBound
      ? `Daily submissions are incomplete. Comparison uses the ${basis}.`
      : `Daily submissions under the ${basis}.`, facts);
}

export function knownDrainState(status) {
  return typeof status === 'string' && Object.hasOwn(jobStates, status);
}

export async function readDrainQueue(call, signal, { includeHistory = false } = {}) {
  const read = (tool, args) => withDeadline(() => call(tool, args, { signal }), signal);
  // Stats require full queue access upstream. An agent-scoped list can return
  // an empty view of jobs owned by other callers.
  const [stats, rawHistory, ...pending] = await Promise.all([
    read('get_job_stats', {}),
    includeHistory ? read('list_jobs', drainQuery) : [],
    ...pendingDrainStates.map(status => read('list_jobs', { name: drainName, status, limit: 1 })),
  ]);
  const history = drainJobs(rawHistory);
  const lists = pending.map(value => drainJobs(value, 1));
  if (!complete(stats) || !complete(stats.by_status) || !Object.values(stats.by_status).every(count) ||
      !history || !history.every(({ job }) => knownDrainState(job.status)) ||
      lists.some((list, i) => !list || list.some(({ job }) => job.status !== pendingDrainStates[i]))) return null;
  return {
    history,
    pending: lists.some(list => list.length) || history.some(({ job }) => pendingDrainStates.includes(job.status)),
  };
}

export function createDrainInterlock(onChange = () => {}) {
  let owner = null;
  let revision = 0;
  return {
    get owner() { return owner; },
    get revision() { return revision; },
    reserve(operation) {
      if (owner) return null;
      owner = operation;
      revision++;
      onChange();
      return () => {
        owner = null;
        revision++;
        onChange();
      };
    },
  };
}

function latestJob(jobs) {
  if (!jobs) return unknown('Latest drain submission unavailable.');
  if (!jobs.length) return check('inactive', 'No drain submissions returned.');
  const { job, time } = jobs[0];
  const retryId = job.data?.retryRequestId;
  const key = job.idempotency_key;
  const automatic = typeof key === 'string' && (/^autopilot-extract-atoms-drain:.+:\d{4}-\d{2}-\d{2}$/.test(key) ||
    (key.startsWith(atlasAutoDrainKeyPrefix) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key.slice(atlasAutoDrainKeyPrefix.length))));
  const origin = typeof retryId === 'string' && retryId.trim() ? 'Manual retry' : automatic ? 'Automatic' : 'Unknown';
  const facts = { at: new Date(time).toISOString(), origin };
  if (!knownDrainState(job.status)) {
    return check('unknown', 'Latest drain state unavailable.', facts);
  }
  if (job.status === 'completed' && job.result?.status === 'skipped') {
    return check(job.result.deferred === true ? 'active' : 'inactive',
      job.result.deferred === true ? 'Latest drain was deferred.' : 'Latest drain was skipped.', facts);
  }
  const [state, label] = jobStates[job.status];
  return check(state, `Latest drain submission: ${label}.`, facts);
}

function applicability(engine, backlog, noCheckout, cap) {
  if (engine === 'pglite') return check('inactive', 'Scheduled drain is unavailable on PGlite.');
  if (backlog?.pack_declares_phase === true) return check('inactive', 'The routine pack declares atom extraction.');
  if (noCheckout) {
    return check('inactive', 'Scheduled drain has no checked-out sources.');
  }
  if (cap === 0) return check('inactive', 'The Atlas budget setting allows zero automatic submissions.');
  if (engine !== 'postgres' || backlog?.pack_declares_phase !== false) {
    return unknown('Scheduled drain applicability unavailable.');
  }
  return unknown('The routine pack omits atom extraction. Scheduler enablement is unverified.');
}

export const isMalformed = failure => typeof failure?.reason === 'string' &&
  (failure.reason.startsWith('malformed model output:') || failure.reason === 'The accepted atom extraction produced malformed output.');

export const latestExtractionReport = jobs => jobs?.find(({ job }) => complete(job.result) &&
  job.result.phase === 'extract_atoms' && count(job.result.failure_count));

export function extractionFailures(jobs) {
  if (jobs?.length === 0) return check('inactive', 'No drain submissions returned.');
  const latest = latestExtractionReport(jobs);
  if (!latest) return unknown('No retained drain result reports item-level extraction failures.');
  const { job: { result }, time } = latest;
  const facts = { count: result.failure_count, at: new Date(time).toISOString() };
  const malformed = Array.isArray(result.failures) ? result.failures.filter(isMalformed).length : 0;
  if (malformed > 0 && malformed <= result.failure_count) {
    facts.counts = { malformed };
    facts.malformedLowerBound = result.omitted_failure_count !== 0 || result.failures.length !== result.failure_count;
  }
  return check(result.failure_count > 0 ? 'danger' : 'healthy',
    'Item-level extraction failures in the latest reporting drain. Items can be pages or transcripts.', facts);
}

export function drainHealth(rawJobs, backlogCheck, engine, noCheckout, now, budgetSetting) {
  const backlog = backlogCheck?.details;
  const valid = complete(backlog) && count(backlog.backlog);
  const jobs = drainJobs(rawJobs);
  const { cap, basis } = dailyBudget(budgetSetting);
  return {
    drain: {
      applicability: applicability(engine, valid ? backlog : null, noCheckout, cap),
      backlog: valid
        ? check(backlog.backlog === 0 ? 'healthy' : backlogCheck.status === 'ok' ? 'active' : 'danger',
          'Pages awaiting atom extraction.', { count: backlog.backlog })
        : unknown('Atom extraction backlog unavailable.'),
      budget: budgetCheck(jobs, now, cap, basis),
      latest: latestJob(jobs),
    },
    extractionFailures: extractionFailures(jobs),
  };
}
