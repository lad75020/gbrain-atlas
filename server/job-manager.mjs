const limit = 20;
const fields = ['id', 'name', 'status', 'queue', 'created_at', 'progress'];
const states = new Set(['active', 'waiting', 'delayed', 'paused', 'completed', 'failed', 'dead', 'cancelled']);
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const label = (value, fallback) => typeof value === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,79}$/i.test(value) ? value : fallback;

function project(row) {
  if (!row || !count(row.id) || !states.has(row.status)) return null;
  const value = row.progress;
  const done = count(value?.done), total = count(value?.total);
  return {
    id: row.id, name: label(row.name, 'Job'), queue: label(row.queue, 'Other queue'), status: row.status,
    progress: done !== null && total > 0 && done <= total ? { done, total } : null,
  };
}

export async function readJobManager(call, canCancel, signal) {
  const read = (tool, args) => Promise.resolve().then(() => call(tool, args, {
    signal, timeout: 3500, rejectIncomplete: false,
  })).catch(() => null);
  const [stats, active, recent] = await Promise.all([
    read('get_job_stats', { since_hours: 1 }),
    read('list_jobs', { status: 'active', fields, limit }),
    read('list_jobs', { fields, limit }),
  ]);
  const running = Array.isArray(active) ? active.map(project).filter(job => job?.status === 'active') : null;
  const activeComplete = running !== null && running.length === active.length && !active.some(row => row?.truncated || row?.next_cursor);
  const history = Array.isArray(recent) ? recent.map(project).filter(Boolean) : null;
  return {
    canCancel, running, recent: history,
    activeCount: count(stats?.queue_health?.active) ?? (activeComplete ? running.length : null),
    waitingCount: count(stats?.queue_health?.waiting), stalledCount: count(stats?.queue_health?.stalled),
    activePartial: running !== null && (!activeComplete || (count(stats?.queue_health?.active) ?? 0) > running.length),
  };
}

export function createJobCancellation(call) {
  const pending = new Set();
  const reply = (status, state) => ({ status, body: { state } });
  return async body => {
    if (!body || Object.keys(body).length !== 1 || !count(body.id)) return reply(400, 'invalid');
    const { id } = body;
    if (pending.has(id) || pending.size >= 4) return reply(409, 'busy');
    pending.add(id);
    const request = (name) => call(name, { id }, { signal: AbortSignal.timeout(4500), timeout: 4500 });
    try {
      let before;
      try { before = await request('get_job_progress'); }
      catch { return reply(503, 'unavailable'); }
      if (before?.id !== id || before.status !== 'active') return reply(409, 'not-active');
      try { await request('cancel_job'); }
      catch { /* The mutation may have applied before the reply was lost. Never retry it here. */ }
      try {
        const after = await request('get_job_progress');
        if (after?.id === id && after.status === 'cancelled') return reply(200, 'cancelled');
      } catch { /* No read-back means no confirmed cancellation. */ }
      return reply(502, 'unverified');
    } finally { pending.delete(id); }
  };
}
