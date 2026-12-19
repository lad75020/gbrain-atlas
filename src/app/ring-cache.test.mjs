import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('./ring-cache.ts', import.meta.url), 'utf8');
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function loadModule(indexedDB) {
  const exports = {};
  runInNewContext(transpiled, { exports, indexedDB });
  return exports;
}

const graph = (marker = 'cached') => ({
  pages: [{ slug: marker, sourceId: 'brain', title: marker, type: 'note', createdAt: null, updatedAt: null, tags: [] }],
  links: [{ from: marker, to: marker, type: 'related_to', source: 'fixture' }],
  linkErrors: 0,
  dateField: 'updated',
});
const context = { instance: 'fixture-instance', revision: 0 };

test('Ring cache keys distinguish type and the complete date filter', async () => {
  const { ringCacheKey } = loadModule(undefined);
  assert.notEqual(ringCacheKey('All pages', {}), ringCacheKey('note', {}));
  assert.notEqual(ringCacheKey('All pages', { start: '2026-12-01' }), ringCacheKey('All pages', { end: '2026-12-01' }));
  assert.notEqual(ringCacheKey('All pages', { start: '2026-12-01', field: 'created' }),
    ringCacheKey('All pages', { start: '2026-12-01', field: 'updated' }));
  assert.equal(ringCacheKey('All pages', { field: 'updated', end: '2026-12-02', start: '2026-12-01' }),
    ringCacheKey('All pages', { start: '2026-12-01', end: '2026-12-02', field: 'updated' }));
});

test('Ring cache stores complete graphs and returns them without a TTL', async () => {
  const requests = [];
  const records = new Map();
  const request = (result, error = false) => {
    const value = { result, error, onsuccess: null, onerror: null };
    requests.push(value);
    queueMicrotask(() => error ? value.onerror?.() : value.onsuccess?.());
    return value;
  };
  const objectStore = {
    get: key => request(records.get(key)),
    put: value => { records.set(value.key, structuredClone(value)); return request(undefined); },
    delete: key => { records.delete(key); return request(undefined); },
    clear: () => { records.clear(); return request(undefined); },
  };
  const transaction = { objectStore: () => objectStore };
  const db = {
    transaction: () => transaction,
    objectStoreNames: { contains: () => true },
    createObjectStore: () => objectStore,
  };
  const indexedDB = { open: () => {
    const value = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
    queueMicrotask(() => value.onsuccess?.());
    return value;
  } };
  const { RingCache } = loadModule(indexedDB);
  const cache = new RingCache();
  const key = 'ring-key';
  assert.equal(await cache.read(key), undefined);
  await cache.write(key, graph(), context);
  assert.deepEqual(await cache.read(key), { key, graph: graph(), savedAt: records.get(key).savedAt, ...context });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await cache.read(key)).graph.pages[0].slug, 'cached');
  await cache.delete(key);
  assert.equal(await cache.read(key), undefined);
});

test('Ring cache orders invalidation after an in-flight write', async () => {
  let releasePut;
  const records = new Map();
  const operations = [];
  const request = (operation, result, beforeSuccess) => {
    const value = { result, onsuccess: null, onerror: null };
    operations.push(operation);
    if (beforeSuccess) {
      queueMicrotask(() => {
        releasePut = () => { beforeSuccess(); value.onsuccess?.(); };
      });
    } else {
      queueMicrotask(() => value.onsuccess?.());
    }
    return value;
  };
  const objectStore = {
    get: key => request('get', records.get(key)),
    put: value => request('put', undefined, () => records.set(value.key, structuredClone(value))),
    clear: () => { records.clear(); operations.push('clear'); return request('clear-request', undefined); },
    delete: key => { records.delete(key); return request('delete', undefined); },
  };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => ({ objectStore: () => objectStore }),
  };
  const indexedDB = { open: () => {
    const value = { result: db, onsuccess: null, onerror: null };
    queueMicrotask(() => value.onsuccess?.());
    return value;
  } };
  const { RingCache } = loadModule(indexedDB);
  const cache = new RingCache();
  const writing = cache.write('key', graph('old'), context);
  await new Promise(resolve => setImmediate(resolve));
  const clearing = cache.clear();
  releasePut();
  await Promise.all([writing, clearing]);
  assert.equal(records.size, 0);
  assert.deepEqual(operations, ['put', 'clear', 'clear-request']);
});

test('Ring cache serializes an old write behind a clear without resurrecting stale data', async () => {
  const records = new Map();
  const operations = [];
  let releaseFirstPut;
  const request = (operation, result) => {
    const value = { result, onsuccess: null, onerror: null };
    operations.push(operation);
    if (operation === 'put-old' && !releaseFirstPut) {
      queueMicrotask(() => {
        releaseFirstPut = () => {
          records.set('key', graph('old'));
          value.onsuccess?.();
        };
      });
    } else {
      queueMicrotask(() => value.onsuccess?.());
    }
    return value;
  };
  const objectStore = {
    get: key => request('get', records.get(key)),
    put: value => request(value.graph.pages[0].slug === 'old' ? 'put-old' : 'put-new', undefined),
    clear: () => { records.clear(); return request('clear', undefined); },
    delete: key => { records.delete(key); return request('delete', undefined); },
  };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => ({ objectStore: () => objectStore }),
  };
  const indexedDB = { open: () => {
    const value = { result: db, onsuccess: null, onerror: null };
    queueMicrotask(() => value.onsuccess?.());
    return value;
  } };
  const { RingCache } = loadModule(indexedDB);
  const cache = new RingCache();
  const oldWrite = cache.write('key', graph('old'), context);
  await new Promise(resolve => setImmediate(resolve));
  const clearing = cache.clear();
  releaseFirstPut();
  await Promise.all([oldWrite, clearing]);
  assert.equal(records.size, 0);
  assert.deepEqual(operations, ['put-old', 'clear']);
});

test('Ring cache rejects direct writes of incomplete graphs', async () => {
  const records = new Map();
  const request = result => {
    const value = { result, onsuccess: null, onerror: null };
    queueMicrotask(() => value.onsuccess?.());
    return value;
  };
  const objectStore = {
    get: key => request(records.get(key)),
    put: value => { records.set(value.key, structuredClone(value)); return request(undefined); },
    clear: () => { records.clear(); return request(undefined); },
    delete: key => { records.delete(key); return request(undefined); },
  };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => ({ objectStore: () => objectStore }),
  };
  const indexedDB = { open: () => {
    const value = { result: db, onsuccess: null, onerror: null };
    queueMicrotask(() => value.onsuccess?.());
    return value;
  } };
  const { RingCache } = loadModule(indexedDB);
  const cache = new RingCache();
  const incomplete = graph();
  incomplete.linkErrors = 1;
  await cache.write('key', incomplete, context);
  assert.equal(records.size, 0);
});

test('Ring cache rejects incomplete graphs and malformed metadata', () => {
  const { validCachedGraph } = loadModule(undefined);
  const incomplete = graph();
  incomplete.linkErrors = 1;
  assert.equal(validCachedGraph({ key: 'x', graph: incomplete, savedAt: 1 }), undefined);
  const negative = graph();
  negative.linkErrors = -1;
  assert.equal(validCachedGraph({ key: 'x', graph: negative, savedAt: 1 }), undefined);
  const notFinite = graph();
  notFinite.linkErrors = Number.NaN;
  assert.equal(validCachedGraph({ key: 'x', graph: notFinite, savedAt: 1 }), undefined);
  const badDate = graph();
  badDate.dateField = 'modified';
  assert.equal(validCachedGraph({ key: 'x', graph: badDate, savedAt: 1 }), undefined);
  const dangling = graph();
  dangling.links[0].to = 'missing';
  assert.equal(validCachedGraph({ key: 'x', graph: dangling, savedAt: 1 }), undefined);
});

test('Ring cache ignores malformed entries and storage failures fall back safely', async () => {
  const failingRequest = () => {
    const value = { result: undefined, error: new Error('blocked'), onsuccess: null, onerror: null };
    queueMicrotask(() => value.onerror?.());
    return value;
  };
  const indexedDB = { open: failingRequest };
  const { RingCache, validCachedGraph } = loadModule(indexedDB);
  const cache = new RingCache();
  assert.equal(await cache.read('missing'), undefined);
  await cache.write('missing', graph(), context);
  await cache.delete('missing');
  assert.equal(validCachedGraph({ key: 'x', graph: null, savedAt: 1 }), undefined);
  assert.equal(validCachedGraph({ key: 'x', graph: graph(), savedAt: 1 }).pages[0].slug, 'cached');
});
