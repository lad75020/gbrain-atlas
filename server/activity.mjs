import { loadAllPages, parseDateRange } from './graph.mjs';

const dayMs = 86_400_000;

export function activityRange(start, end, field) {
  const range = parseDateRange(start, end, field);
  return range?.from !== undefined && range.until !== undefined && range.until - range.from <= 366 * dayMs
    ? range : null;
}

const serializeDay = ({ date, counts }) => ({ date, counts: [...counts].sort(([a], [b]) => a.localeCompare(b))
  .map(([type, count]) => ({ type, count })) });

export async function pageActivity(call, range, signal, onProgress, includeDate = () => true) {
  const days = [];
  for (let time = range.from; time < range.until; time += dayMs) {
    days.push({ date: new Date(time).toISOString().slice(0, 10), counts: new Map() });
  }
  const seen = new Set();
  const changed = new Set();
  await loadAllPages(call, undefined, { range, signal, collect: false, onWindow: onProgress && (() => {
    onProgress({ days: [...changed].map(serializeDay) });
    changed.clear();
  }), onMatch(page, time) {
    const key = JSON.stringify([page.source_id || 'brain', page.slug]);
    const day = days[Math.floor((time - range.from) / dayMs)];
    if (!includeDate(day.date) || seen.has(key)) return;
    seen.add(key);
    const { counts } = day;
    if (onProgress) changed.add(day);
    const type = page.type || 'page';
    counts.set(type, (counts.get(type) ?? 0) + 1);
  } });
  return { days: days.map(serializeDay) };
}
