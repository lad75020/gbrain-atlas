import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { gbrainPath } from './gbrain.mjs';
import {
  atlasAutoDrainKeyPrefix, budgetCheck, createDrainInterlock, dailyBudget, drainJobs, drainName, drainQuery, knownDrainState, pendingDrainStates, readDrainQueue,
} from './drain-health.mjs';
import { complete, count, timestamp, withDeadline } from './health-values.mjs';
import { atomBacklogChecks, atomBacklogDeadlineMs, doctorCheck } from './operations-health.mjs';

const executeFile = promisify(execFile);
const deadlineMs = 8000;
const windowSeconds = 120;
const queue = 'default';
const maxAttempts = 1;
const timeoutMs = 600000;
const statusDeadlineMs = 3000;
const queueStatusDeadlineMs = 6000;
const statusIntervalMs = 1500;
const backlogRetryMinMs = 5000;
const backlogRetryMaxMs = 60_000;
const idleQueueIntervalMs = 15_000;
const autoJobDeadlineMs = 12 * 60_000;
const autoJobReadLimit = 3;
const acceptanceWindowMs = 2 * 60_000;
const refused = (status, error) => ({ status, body: { error } });
const inProgress = state => state === 'queued' || state === 'running';

function drainReceipt(job, sourceId) {
  return complete(job) && count(job.id) && job.id > 0 && job.name === drainName &&
    job.queue === queue && knownDrainState(job.status) && timestamp(job.created_at) !== null &&
    complete(job.data) && job.data.sourceId === sourceId && job.data.window === windowSeconds &&
    Object.keys(job.data).every(key => ['sourceId', 'window', '__param_hash', '__submitter'].includes(key)) &&
    (job.data.__submitter === undefined || job.data.__submitter === 'cli:jobs') &&
    job.max_attempts === maxAttempts && job.timeout_ms === timeoutMs;
}

function manualState(job) {
  if (job.status === 'active') return 'running';
  if (pendingDrainStates.includes(job.status)) return 'queued';
  if (job.status === 'completed' && job.result?.status === 'skipped') {
    return job.result.deferred === true ? 'deferred' : 'skipped';
  }
  return job.status;
}

async function freshBacklog(read, sourceId, signal) {
  const report = await read('run_doctor', atomBacklogChecks, signal);
  const row = doctorCheck(report, 'extract_atoms_backlog');
  const details = row?.details;
  if (!complete(details) || !count(details.backlog) || row.status === 'fail' ||
      (details.backlog === 0 && row.status !== 'ok')) return null;
  const total = details.backlog;
  const sources = details.backlog_by_source;
  if (sources !== undefined) {
    if (!Array.isArray(sources)) return null;
    const counts = new Map();
    for (const entry of sources) {
      if (!complete(entry) || typeof entry.source_id !== 'string' || !entry.source_id ||
          !count(entry.backlog) || counts.has(entry.source_id)) return null;
      counts.set(entry.source_id, entry.backlog);
    }
    if ([...counts.values()].reduce((sum, n) => sum + n, 0) !== total) return null;
    return { total, target: counts.get(sourceId) ?? 0 };
  }
  if (total === 0) return { total, target: 0 };
  // Doctor omits its breakdown for small backlogs and some healthy reports.
  // Include archived sources because the Doctor page count can include them.
  const roster = await read('sources_list', { include_archived: true }, signal);
  if (!complete(roster) || !Array.isArray(roster.sources)) return null;
  const ids = roster.sources.map(source => source?.id);
  if (new Set(ids).size !== ids.length || !roster.sources.every(source =>
    complete(source) && typeof source.id === 'string' && source.id && count(source.page_count))) return null;
  const candidates = roster.sources.filter(source => source.page_count > 0);
  if (candidates.length !== 1 || candidates[0].id !== sourceId || candidates[0].page_count < total) return null;
  return { total, target: total };
}

export function createAtomDrain(call, {
  cli, sourceId = 'brain', budget, trustedMcp, execute = executeFile, now = Date.now,
  interlock = createDrainInterlock(), invalidateHealth = () => {}, onChange = () => {}, onGraphMutation = () => {}, links,
  schedule = (fn, delay) => setTimeout(fn, delay).unref(), cancel = clearTimeout,
} = {}) {
  let tracked;
  let queueObservation;
  let auto;
  let tick;
  let timer;
  let closed = false;
  let backlog = null;
  let linkBacklog = null;
  let linksRunning = false;
  let atomBacklog = null;
  let reason = null;
  const { cap, basis } = dailyBudget(budget);
  const canSubmit = trustedMcp && typeof cli === 'string' && isAbsolute(cli) && !cli.includes('\0') &&
    typeof sourceId === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(sourceId) && cap !== null;
  const read = (tool, args, signal) => withDeadline(() => call(tool, args, { signal }), signal);

  async function maintenanceBlock(signal) {
    const idle = await links.idle(signal);
    return signal.aborted || idle === null ? 'Atlas could not verify whether GBrain maintenance is idle.'
      : idle ? null : 'GBrain already has queued or active maintenance work.';
  }

  async function submitAtomDrain(session) {
    if (!canSubmit || closed) return refused(503, 'Atom extraction is unavailable with the current Atlas configuration.');
    if (auto && !session) return refused(409, 'Turn off automatic extraction before submitting manually.');
    const release = interlock.reserve('submitting');
    if (!release) return refused(409, interlock.owner === 'repairing'
      ? 'A page repair is already in progress.' : 'An extraction request is already in progress.');
    try {
      const deadline = AbortSignal.timeout(deadlineMs);
      const signal = session ? AbortSignal.any([deadline, session.controller.signal]) : deadline;
      const observed = await readDrainQueue(call, signal, { includeHistory: true });
      if (!observed) return refused(503, 'Atlas could not verify the atom extraction queue.');
      if (observed.pending) return refused(409, 'An atom extraction job is already pending.');
      const { history } = observed;
      const daily = budgetCheck(history, now(), cap, basis);
      if (daily.lowerBound && (!session || daily.count < cap)) {
        return refused(503, 'Atlas could not verify the daily atom extraction count.');
      }
      if (daily.count >= cap) return refused(409, 'The daily atom extraction cap has been reached.');
      if (session && links) {
        const blocked = await maintenanceBlock(AbortSignal.any([session.controller.signal, AbortSignal.timeout(deadlineMs)]));
        if (blocked) return refused(409, blocked);
      }
      if (closed || (session && auto !== session)) return refused(409, 'Automatic extraction is off.');

      const key = session ? `${atlasAutoDrainKeyPrefix}${randomUUID()}` : undefined;
      const matches = job => drainReceipt(job, sourceId) && (!key || job.idempotency_key === key);
      const uncertain = () => {
        if (session && auto === session) {
          session.acceptance = { key, until: now() + acceptanceWindowMs };
          return { status: 202, body: {} };
        }
        return refused(502, 'The atom extraction submission could not be verified. Check GBrain health before trying again.');
      };
      try {
        const { stdout } = await execute(cli, [
          'jobs', 'submit', drainName, '--params', JSON.stringify({ sourceId, window: windowSeconds }),
          '--queue', queue, '--max-attempts', String(maxAttempts), '--timeout-ms', String(timeoutMs),
          // CLI backpressure covers waiting rows for this source and queue.
          // It cannot exclude arbitrary concurrent external submissions.
          ...(session ? ['--max-waiting', '1', '--idempotency-key', key] : []),
        ], { env: { ...process.env, PATH: gbrainPath }, timeout: deadlineMs, maxBuffer: 64 * 1024, killSignal: 'SIGKILL', shell: false });
        const job = JSON.parse(stdout);
        if (!matches(job) || job.coalesced === true ||
            history.some(entry => entry.job.id === job.id)) return uncertain();
        const confirmed = await read('get_job', { id: job.id }, AbortSignal.timeout(deadlineMs));
        if (!matches(confirmed) || confirmed.id !== job.id ||
            confirmed.created_at !== job.created_at) return uncertain();
        tracked = {
          id: job.id, createdAt: confirmed.created_at, state: manualState(confirmed), key,
          nextRead: now() + statusIntervalMs,
        };
        return { status: 202, body: { jobId: job.id } };
      } catch {
        return uncertain();
      }
    } finally {
      release();
    }
  }

  async function readTracked(job, signal) {
    const result = await read('get_job', { id: job.id }, signal);
    return drainReceipt(result, sourceId) && result.id === job.id && result.created_at === job.createdAt &&
      (!job.key || result.idempotency_key === job.key)
      ? result : result == null ? null : undefined;
  }

  function recordState(job, result) {
    const state = result ? manualState(result) : 'unavailable';
    const changed = job === tracked && job.state !== state;
    if (changed) queueObservation = undefined;
    job.state = state;
    job.nextRead = now() + (state === 'unavailable' ? 5000 : statusIntervalMs);
    if (changed) {
      onChange();
      if (!inProgress(state) && state !== 'unavailable') invalidateHealth();
    }
  }

  function refreshTracked(job) {
    if (!job || (!inProgress(job.state) && job.state !== 'unavailable')) return;
    if (job.refresh || now() < job.nextRead) return job.refresh;
    job.refresh = readTracked(job, AbortSignal.timeout(statusDeadlineMs))
      .then(result => recordState(job, result)).finally(() => { job.refresh = undefined; });
    return job.refresh;
  }

  function finishAuto(message) {
    const session = auto;
    auto = undefined;
    reason = message;
    session?.controller.abort();
    if (timer !== undefined) cancel(timer);
    timer = undefined;
    onChange();
  }

  async function runLinks(session, before, signal, stop) {
    const release = interlock.reserve('extracting-links');
    if (!release) return stop('Wait for the current Atlas operation to finish.');
    try {
      const observed = await readDrainQueue(call, signal(deadlineMs));
      if (!observed) return stop('Atlas could not verify the atom extraction queue before extracting links.');
      if (observed.pending) return stop('An atom extraction job is already pending.');
      const blocked = await maintenanceBlock(signal(deadlineMs));
      if (blocked) return stop(blocked);
      if (auto !== session || closed) return;
      linksRunning = true;
      onChange();
      const verified = await links.run();
      if (!verified) {
        linkBacklog = null;
        return stop('Atlas could not verify the link extraction batch. No automatic retry was made.');
      }
      // An already started batch finishes even if the switch is turned off.
      linkBacklog = await links.backlog(AbortSignal.timeout(atomBacklogDeadlineMs));
      if (auto !== session) return;
      if (linkBacklog === null) return stop('Atlas could not verify the remaining link backlog.');
      if (linkBacklog >= before) return stop('The link extraction batch made no verified backlog progress.');
      onGraphMutation();
      onChange();
      session.preferLinks = false;
      if (linkBacklog === 0 && atomBacklog === 0) return stop('No atom or link extraction work remains for the configured source.');
    } finally {
      linksRunning = false;
      invalidateHealth();
      release();
    }
  }

  async function advance(session) {
    const stop = message => { if (auto === session) finishAuto(message); };
    const signal = ms => AbortSignal.any([session.controller.signal, AbortSignal.timeout(ms)]);
    if (session.acceptance) {
      const { key, until } = session.acceptance;
      if (now() >= until) return stop('GBrain did not confirm the atom submission in time. No duplicate job was submitted.');
      const rows = drainJobs(await read('list_jobs', drainQuery, signal(deadlineMs)));
      if (auto !== session) return;
      const candidates = rows?.filter(({ job }) => job.idempotency_key === key) ?? [];
      if (!candidates.length) return;
      const candidate = candidates[0].job;
      if (candidates.length !== 1 || !drainReceipt(candidate, sourceId)) {
        return stop('GBrain returned a conflicting atom extraction receipt.');
      }
      const target = { id: candidate.id, createdAt: candidate.created_at, key };
      const exact = await readTracked(target, signal(deadlineMs));
      if (auto !== session || exact === null) return;
      if (!exact) return stop('GBrain returned a conflicting atom extraction receipt.');
      recordState(target, exact);
      tracked = session.job = target;
      queueObservation = undefined;
      session.until = now() + autoJobDeadlineMs;
      session.acceptance = undefined;
      return;
    }
    // Keep verified completion across backlog retries without applying the
    // running-job deadline to a job that has already finished.
    let result = session.completedResult;
    if (session.job && !result) {
      if (now() >= session.until) return stop('Timed out waiting for the atom extraction job.');
      const job = await readTracked(session.job, signal(statusDeadlineMs));
      if (auto !== session) return;
      recordState(session.job, job);
      // Retry an unavailable read, not a submission. A conflicting receipt
      // still stops immediately, and no new job can start without readback.
      if (job === null) {
        session.readFailures = (session.readFailures ?? 0) + 1;
        if (session.readFailures < autoJobReadLimit) return;
      }
      if (!job) return stop('Atlas could not verify the exact atom extraction job.');
      session.readFailures = 0;
      if (inProgress(session.job.state)) return;
      invalidateHealth();
      if (session.job.state !== 'completed') return stop(`GBrain reported the atom extraction job as ${session.job.state}.`);
      result = job.result;
      if (!complete(result) || result.phase !== 'extract_atoms' || result.status !== 'ok' ||
          result.deferred === true || result.stopped === 'provider_failure' ||
          (result.failure_count !== undefined && !count(result.failure_count))) {
        return stop('Atlas could not verify a successful atom extraction result.');
      }
      session.completedResult = result;
    } else if (!session.job && tracked && (inProgress(tracked.state) || tracked.state === 'unavailable')) {
      const previous = tracked;
      await previous.refresh;
      if (auto !== session) return;
      const job = await readTracked(previous, signal(statusDeadlineMs));
      if (auto !== session) return;
      recordState(previous, job);
      if (!job) return stop('Atlas could not verify the previous atom extraction job.');
      if (inProgress(previous.state)) return stop('An atom extraction job is already pending.');
    }
    const fresh = await freshBacklog(read, sourceId, signal(atomBacklogDeadlineMs));
    if (auto !== session) return;
    backlog = fresh?.total ?? null;
    atomBacklog = fresh?.target ?? null;
    if (!fresh) {
      session.backlogRetryMs = Math.min(backlogRetryMaxMs, (session.backlogRetryMs ?? backlogRetryMinMs / 2) * 2);
      reason = 'Atlas could not verify the atom backlog for the configured source. Retrying the check automatically; no new extraction will start until verified.';
      return;
    }
    session.backlogRetryMs = undefined;
    reason = null;
    // The job's remaining count is for pages in this source. Its extracted
    // atom count can include transcripts, so it cannot prove page progress.
    const progressed = result && count(result.remaining) && count(result.batches) &&
      result.batches > 0 && result.remaining < session.before;
    if (progressed) {
      onGraphMutation();
      onChange();
    }
    if (fresh.target > 0 && result && fresh.target >= session.before && !progressed) {
      return stop('The atom extraction batch made no verified page backlog progress.');
    }
    session.job = undefined;
    session.completedResult = undefined;
    if (links) {
      linkBacklog = await links.backlog(signal(atomBacklogDeadlineMs));
      if (auto !== session) return;
      if (linkBacklog === null) return stop('Atlas could not verify the fresh link extraction backlog.');
      if (linkBacklog > 0 && (fresh.target === 0 || session.preferLinks)) return runLinks(session, linkBacklog, signal, stop);
    }
    if (fresh.total === 0) return stop(links ? 'GBrain reported zero pages awaiting atom or link extraction.' : 'GBrain reported zero pages awaiting atom extraction.');
    if (fresh.target === 0) return stop('Remaining backlog belongs to other sources.');
    const response = await submitAtomDrain(session);
    invalidateHealth();
    if (auto !== session) return;
    if (response.status !== 202) return stop(response.body.error);
    if (!session.acceptance) session.job = tracked;
    session.preferLinks = true;
    session.until = now() + autoJobDeadlineMs;
    session.before = fresh.target;
  }

  function scheduleTick(session, delay) {
    timer = schedule(() => {
      timer = undefined;
      if (auto !== session) return;
      tick = advance(session).catch(() => {
        if (auto === session) finishAuto('Automatic extraction could not be verified.');
      }).finally(() => {
        tick = undefined;
        onChange();
        if (auto === session) scheduleTick(session, session.backlogRetryMs ?? statusIntervalMs);
      });
      return tick;
    }, delay);
  }

  submitAtomDrain.autoStatus = () => ({ enabled: Boolean(auto), available: Boolean(canSubmit && !closed), backlog,
    atomBacklog, linkBacklog, operation: linksRunning ? 'links' : auto?.acceptance ? 'verifying'
      : auto?.job && inProgress(tracked?.state) ? 'atoms' : null, reason });
  submitAtomDrain.setAuto = enabled => {
    if (typeof enabled !== 'boolean') return refused(400, 'Expected a boolean automatic extraction setting.');
    if (enabled === Boolean(auto)) return { status: 200, body: submitAtomDrain.autoStatus() };
    if (!enabled) finishAuto('Turned off. Any started extraction can still finish.');
    else {
      if (!canSubmit || closed) return refused(503, 'Automatic extraction is unavailable with the current Atlas configuration.');
      if (tick || interlock.owner) return refused(409, 'Wait for the current Atlas operation to finish.');
      auto = { controller: new AbortController() };
      backlog = null;
      atomBacklog = null;
      linkBacklog = null;
      reason = null;
      scheduleTick(auto, 0);
      onChange();
    }
    return { status: 200, body: submitAtomDrain.autoStatus() };
  };
  submitAtomDrain.stop = () => {
    closed = true;
    finishAuto('Atlas is shutting down.');
    return tick;
  };

  function observeQueue(revision) {
    if (!trustedMcp) return 'unavailable';
    if (queueObservation?.revision === revision &&
        (queueObservation.refresh || now() < queueObservation.expires)) {
      return queueObservation.refresh ?? queueObservation.lock;
    }
    const observation = { revision };
    queueObservation = observation;
    observation.refresh = readDrainQueue(call, AbortSignal.timeout(queueStatusDeadlineMs)).then(queue => {
      observation.lock = !queue ? 'unavailable' : queue.pending ? 'pending' : 'clear';
      observation.expires = now() + (!queue || queue.pending ? statusIntervalMs : idleQueueIntervalMs);
      observation.refresh = undefined;
      return observation.lock;
    });
    return observation.refresh;
  }

  function snapshot(repairLock) {
    return { job: tracked ? { id: tracked.id, state: tracked.state } : null, repairLock };
  }

  submitAtomDrain.status = async () => {
    if (interlock.owner) return snapshot(interlock.owner);
    if (auto?.acceptance) return snapshot('submitting');
    const revision = interlock.revision;
    if (!auto) await refreshTracked(tracked);
    if (interlock.revision !== revision) return snapshot(interlock.owner ?? 'unavailable');
    if (inProgress(tracked?.state)) return snapshot('pending');
    const lock = await observeQueue(revision);
    if (interlock.revision !== revision) return snapshot(interlock.owner ?? 'unavailable');
    return snapshot(inProgress(tracked?.state) ? 'pending' : lock);
  };
  return submitAtomDrain;
}
