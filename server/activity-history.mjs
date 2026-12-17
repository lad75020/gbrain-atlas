import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pageActivity } from './activity.mjs';
import { parseDateRange } from './graph.mjs';

const dayMs = 86_400_000;
const dateOf = time => new Date(time).toISOString().slice(0, 10);
const empty = () => ({ version: 1, created: [], updated: [] });
const validDay = day => typeof day?.date === 'string' && parseDateRange(day.date, day.date) && Array.isArray(day.counts) &&
  day.counts.every(row => typeof row?.type === 'string' && Number.isSafeInteger(row.count) && row.count > 0);

export function createActivityHistory(path, { now = Date.now, warn = console.warn } = {}) {
  let writes = Promise.resolve();
  const warnCache = error => warn('Atlas activity history unavailable:', error.code ?? error.message);
  async function read() {
    try {
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error('Invalid history file permissions');
        const state = JSON.parse(await handle.readFile('utf8'));
        if (state?.version !== 1 || ![state.created, state.updated].every(days => Array.isArray(days) && days.every(validDay))) {
          throw new Error('Invalid history format');
        }
        return state;
      } finally { await handle.close(); }
    } catch (error) {
      if (error.code !== 'ENOENT') warnCache(error);
      return empty();
    }
  }

  function save(field, days) {
    if (!days.length) return writes;
    writes = writes.then(async () => {
      const state = await read();
      const byDate = new Map(state[field].map(day => [day.date, day]));
      for (const day of days) {
        if (!byDate.has(day.date) || byDate.get(day.date).provisional) byDate.set(day.date, day);
      }
      state[field] = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
      const dir = dirname(path);
      const temp = join(dir, `.activity-${randomUUID()}.tmp`);
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(temp, JSON.stringify(state) + '\n', { mode: 0o600, flag: 'wx' });
        await rename(temp, path);
      } finally { await rm(temp, { force: true }).catch(() => {}); }
    }).catch(warnCache);
    return writes;
  }

  return async (call, range, signal, onProgress) => {
    const today = dateOf(now());
    const { field } = range;
    const state = await read();
    signal?.throwIfAborted();
    const known = new Map(state[field].map(day => [day.date, day]));
    const days = new Map(), missing = new Map();
    for (let time = range.from; time < range.until; time += dayMs) {
      const date = dateOf(time);
      const saved = known.get(date);
      if (saved) days.set(date, { date, counts: saved.counts });
      if (!saved || saved.provisional || date >= today) missing.set(date, time);
    }
    if (days.size) onProgress?.({ days: [...days.values()] });
    if (missing.size) {
      const times = [...missing.values()];
      const result = await pageActivity(call, { from: times[0], until: times.at(-1) + dayMs, field }, signal,
        onProgress, date => missing.has(date));
      signal?.throwIfAborted();
      const fresh = result.days.filter(day => missing.has(day.date));
      for (const day of fresh) days.set(day.date, day);
      // Completed empty buckets also replace any provisional counts shown at startup.
      onProgress?.({ days: fresh.filter(day => !day.counts.length) });
      // A failed or cancelled scan must never mark a date (including zero-count dates) complete.
      await save(field, fresh.filter(day => day.date <= today).map(day => day.date === today ? { ...day, provisional: true } : day));
    }
    return { days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  };
}
