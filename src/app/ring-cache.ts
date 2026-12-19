import type { Graph, UpdateRange } from './models';

const DATABASE_NAME = 'gbrain-atlas';
const DATABASE_VERSION = 1;
const STORE_NAME = 'ring-graphs';

export interface RingCacheEntry {
  key: string;
  graph: Graph;
  savedAt: number;
  instance?: string;
  revision?: number;
}

export function ringCacheKey(type: string, range: UpdateRange): string {
  return JSON.stringify({
    type,
    start: range.start ?? '',
    end: range.end ?? '',
    field: range.field ?? 'updated',
  });
}

export function validCachedGraph(entry: unknown): Graph | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const graph = (entry as Partial<RingCacheEntry>).graph;
  if (!graph || !Array.isArray(graph.pages) || !Array.isArray(graph.links) ||
      !Number.isInteger(graph.linkErrors) || graph.linkErrors !== 0 ||
      (graph.dateField !== undefined && graph.dateField !== 'updated' && graph.dateField !== 'created')) return undefined;
  const validPage = (page: unknown) => !!page && typeof page === 'object' &&
    typeof (page as Graph['pages'][number]).slug === 'string' &&
    typeof (page as Graph['pages'][number]).sourceId === 'string' &&
    typeof (page as Graph['pages'][number]).title === 'string' &&
    typeof (page as Graph['pages'][number]).type === 'string';
  const validLink = (link: unknown) => !!link && typeof link === 'object' &&
    typeof (link as Graph['links'][number]).from === 'string' &&
    typeof (link as Graph['links'][number]).to === 'string' &&
    typeof (link as Graph['links'][number]).type === 'string' &&
    typeof (link as Graph['links'][number]).source === 'string';
  if (!graph.pages.every(validPage) || !graph.links.every(validLink)) return undefined;
  const pageSlugs = new Set(graph.pages.map(page => page.slug));
  return graph.links.every(link => pageSlugs.has(link.from) && pageSlugs.has(link.to)) ? graph : undefined;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export class RingCache {
  private database?: Promise<IDBDatabase>;
  private generation = 0;
  private mutation: Promise<void> = Promise.resolve();

  invalidate() { this.generation++; }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutation.then(operation, operation);
    this.mutation = result.then(() => undefined, () => undefined);
    return result;
  }

  private open(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB is unavailable'));
    this.database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME, { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Could not open the Ring cache'));
      request.onblocked = () => reject(new Error('The Ring cache is blocked by another tab'));
    });
    return this.database;
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    const database = await this.open();
    return database.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
  }

  async read(key: string): Promise<RingCacheEntry | undefined> {
    return this.enqueue(async () => {
      try {
        const entry = await requestResult((await this.store('readonly')).get(key)) as RingCacheEntry | undefined;
        return entry && validCachedGraph(entry) ? entry : undefined;
      } catch {
        return undefined;
      }
    });
  }

  async write(key: string, graph: Graph, context: { instance: string; revision: number }): Promise<void> {
    const generation = this.generation;
    return this.enqueue(async () => {
      if (generation !== this.generation || !validCachedGraph({ key, graph, savedAt: Date.now() })) return;
      try {
        const entry: RingCacheEntry = { key, graph, savedAt: Date.now(), ...context };
        await requestResult((await this.store('readwrite')).put(entry));
      } catch { /* A cache write failure must not discard a successfully loaded graph. */ }
    });
  }

  async delete(key: string): Promise<void> {
    this.invalidate();
    return this.enqueue(async () => {
      try {
        await requestResult((await this.store('readwrite')).delete(key));
      } catch { /* Refresh still bypasses the cache when deletion is unavailable. */ }
    });
  }

  async clear(): Promise<void> {
    this.invalidate();
    return this.enqueue(async () => {
      try {
        await requestResult((await this.store('readwrite')).clear());
      } catch { /* Mutation reloads still bypass the cache when deletion is unavailable. */ }
    });
  }
}
