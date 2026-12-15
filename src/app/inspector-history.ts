import type { PageTarget } from './models';

export interface InspectorHistory {
  entries: readonly PageTarget[];
  cursor: number;
}

function samePage(a: PageTarget, b: PageTarget) {
  return a.slug === b.slug && a.sourceId === b.sourceId;
}

export function recordPage(history: InspectorHistory, page: PageTarget): InspectorHistory {
  const current = history.entries[history.cursor];
  if (current && samePage(current, page)) return history;
  const entries = [...history.entries.slice(0, history.cursor + 1), page].slice(-10);
  return { entries, cursor: entries.length - 1 };
}

export function historyTarget(history: InspectorHistory, direction: -1 | 1, restoreCurrent: boolean) {
  // An empty inspector sits just after the last displayed entry for Back.
  const cursor = direction === -1 && restoreCurrent ? history.cursor : history.cursor + direction;
  const page = history.entries[cursor];
  return page ? { cursor, page } : null;
}

export function replayPage(history: InspectorHistory, cursor: number, page: PageTarget): InspectorHistory | null {
  const target = history.entries[cursor];
  return target && samePage(target, page) ? { ...history, cursor } : null;
}
