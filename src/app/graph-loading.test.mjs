import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ChangeDetectionStrategy, computed, signal } from '@angular/core';
import * as rxjs from 'rxjs';
import ts from 'typescript';

class MemoryRingCache {
  records = new Map();
  reads = [];
  writes = [];
  deletions = [];
  clears = 0;
  pending = Promise.resolve();
  generation = 0;
  writeGate;
  enqueue(operation) {
    const result = this.pending.then(operation, operation);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  async read(key) { return this.enqueue(async () => { this.reads.push(key); return this.records.get(key); }); }
  invalidate() { this.generation++; }
  async write(key, graph, context = { instance: 'fixture', revision: 0 }) {
    const generation = this.generation;
    return this.enqueue(async () => {
      if (generation !== this.generation || graph.linkErrors !== 0) return;
      if (this.writeGate) await this.writeGate;
      this.writes.push({ key, graph, context }); this.records.set(key, { key, graph, savedAt: 1, ...context });
    });
  }
  async delete(key) { return this.enqueue(async () => { this.invalidate(); this.deletions.push(key); this.records.delete(key); }); }
  async clear() { return this.enqueue(async () => { this.invalidate(); this.clears++; this.records.clear(); }); }
}

const transpile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
}).outputText;

function mountApp() {
  const requests = [];
  const layouts = [];
  class BrainApi {}
  class DestroyRef {}
  class Injector {}
  const window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const modules = {
    '@angular/core': {
      ChangeDetectionStrategy, computed, signal,
      Component: () => component => component,
      DestroyRef, Injector,
      inject: token => new Map([
        [BrainApi, {}], [DestroyRef, { onDestroy() {} }], [Injector, {}],
      ]).get(token),
      viewChild: Object.assign(() => () => null, { required: () => () => null }),
      afterNextRender(callback) { callback(); },
    },
    '@angular/common': {}, '@angular/forms': {}, rxjs,
    './brain-api': { BrainApi },
    './settings': { LIGHT_ACCENTS: [] },
    './inspector-history': {}, './inspector-title': { inspectorTitle: () => '' },
    './node-colors': { createNodeColors: () => ({ get: () => '', register() {} }) },
    './connection-removal': {},
    './ring-cache': { RingCache: MemoryRingCache, ringCacheKey: (type, range) => JSON.stringify({ type, start: range.start ?? '', end: range.end ?? '', field: range.field ?? 'updated' }), validCachedGraph: entry => entry?.graph },
    './graph-layout': { arrangeGraph: (pages, knownLinks, links) => {
      layouts.push({ pages: pages.length, knownLinks: knownLinks.length, links: links.length });
      return { nodes: [], edges: [], width: 1000, height: 680, viewBox: '0 0 1000 680' };
    } },
  };
  const exports = {};
  runInNewContext(transpile('./app.ts'), {
    exports, require: name => modules[name] ?? {}, window,
    document: { querySelector: () => null },
    setTimeout, clearTimeout,
    localStorage: { getItem: () => null }, location: { protocol: 'http:', hostname: 'localhost' },
  });
  const app = new exports.App();
  const request = (kind, type, range) => {
    const subject = new rxjs.Subject();
    const observable = new rxjs.Observable(subscriber => {
      const subscription = subject.subscribe(subscriber);
      return () => {
        subject.teardowns = (subject.teardowns ?? 0) + 1;
        subscription.unsubscribe();
      };
    });
    requests.push({ kind, type, range, request: subject });
    return observable;
  };
  app.api = {
    graphStream: (type, range) => request('stream', type, range),
    graphLinks: (type, range) => request('links', type, range),
    atomDrainStatus: () => rxjs.of(null),
    stalePageRepairStatus: () => rxjs.of(null),
    graphMutations: () => rxjs.of(null),
  };
  for (const [name, initial] of Object.entries({
    activeTab: 'exact', focusedTab: 'exact', graphView: 'exact', startDate: '', endDate: '', dateField: 'updated',
    type: 'All pages', scale: 1, loading: true, loadingRemaining: false, linksLoading: false, linksLoaded: false,
    linksError: '', error: '', dateError: false, supportsCreatedDate: false,
    graph: { pages: [], links: [], linkErrors: 0 }, selected: null, detail: null, detailLoading: false,
    focused: false, linksOnly: false, showAllLinks: false, mostLinksOutside: false,
  })) app[name] = signal(initial);
  app.exactRange = {};
  app.activeFilter = { type: 'All pages', range: {} };
  app.nodeColors = { register() {} };
  app.availableTypes = signal([]);
  app.toasts = { success() {}, error() {} };
  app.graphRequest = undefined;
  app.linkRequest = undefined;
  app.ringCache = new MemoryRingCache();
  app.loadGeneration = 0;
  app.graphMutationInstance = 'fixture';
  app.graphMutationRevision = 0;
  return { app, requests, layouts, cache: app.ringCache };
}

const page = slug => ({ slug, title: slug, type: 'note' });
const link = (from, to) => ({ from, to, type: 'related_to', source: 'fixture' });
const settle = () => new Promise(resolve => setImmediate(resolve));
const completeStream = (stream, pages = [page('a')], links = [link('a', 'a')]) => {
  stream.next({ kind: 'pages', pages });
  stream.next({ kind: 'pages-done', dateField: 'updated' });
  stream.next({ kind: 'links', links, linkErrors: 0 });
  stream.complete();
};

test('background graph revisions invalidate Ring while unavailable statuses do not', async () => {
  const { app, cache } = mountApp();
  const mutations = new rxjs.Subject();
  app.api.graphMutations = () => mutations;
  app.ngOnInit();
  mutations.next(null);
  await settle();
  assert.equal(cache.clears, 0);
  mutations.next({ revision: 0, instance: 'fixture' });
  await settle();
  assert.equal(cache.clears, 0);
  mutations.next({ revision: 1, instance: 'fixture' });
  await settle();
  assert.equal(cache.clears, 1);
  mutations.next({ revision: 1, instance: 'fixture' });
  await settle();
  assert.equal(cache.clears, 1);
  mutations.next({ revision: 2, instance: 'fixture' });
  await settle();
  assert.equal(cache.clears, 2);
  mutations.next(null);
  mutations.next({ revision: 0, instance: 'restarted' });
  await settle();
  assert.equal(cache.clears, 3);
  mutations.next({ revision: 1, instance: 'restarted' });
  await settle();
  assert.equal(cache.clears, 4);
});

test('a cache entry from an older server instance is not reused at the same revision', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('before')]);
  await settle();
  assert.equal(cache.records.size, 1);
  app.graphMutationInstance = 'restarted';
  app.graphMutationRevision = 0;
  await app.load();
  assert.equal(requests.length, 2);
  assert.equal(app.graph().pages.length, 0);
});

test('startup initializes the server instance before the initial cache read', async () => {
  const { app, requests, cache } = mountApp();
  const mutations = new rxjs.Subject();
  app.api.graphMutations = () => mutations;
  app.graphMutationInstance = 'fixture';
  app.ngOnInit();
  await settle();
  assert.equal(requests.length, 0);
  mutations.next({ instance: 'fixture', revision: 0 });
  await settle();
  assert.equal(requests.length, 1);
  completeStream(requests[0].request, [page('cached')]);
  await settle();
  app.graphMutationInstance = 'fixture';
  app.graphMutationRevision = 0;
  await app.load();
  assert.equal(requests.length, 1);
  assert.equal(app.graph().pages[0].slug, 'cached');
});

test('the first mutation snapshot preserves a valid same-instance cache entry', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('cached')]);
  await settle();
  assert.equal(cache.records.size, 1);
  const fresh = mountApp();
  fresh.app.graphMutationInstance = '';
  fresh.app.graphMutationRevision = 0;
  fresh.app.ringCache = cache;
  const mutations = new rxjs.Subject();
  fresh.app.api.graphMutations = () => mutations;
  fresh.app.ngOnInit();
  mutations.next({ instance: 'fixture', revision: 0 });
  await settle();
  assert.equal(cache.clears, 0);
  assert.equal(fresh.requests.length, 0);
  assert.equal(fresh.app.graph().pages[0].slug, 'cached');
  mutations.next({ instance: 'restarted', revision: 0 });
  await settle();
  assert.equal(cache.clears, 1);
  assert.equal(fresh.requests.length, 1);
});

test('a fallback stream cannot cache older data under a newer mutation revision', async () => {
  const { app, requests, cache } = mountApp();
  const mutations = new rxjs.Subject();
  app.api.graphMutations = () => mutations;
  app.graphMutationInstance = '';
  app.graphMutationRevision = 0;
  app.ngOnInit();
  await new Promise(resolve => setTimeout(resolve, 2100));
  assert.equal(requests.length, 1);
  requests[0].request.next({ kind: 'pages', pages: [page('before')] });
  requests[0].request.next({ kind: 'pages-done', dateField: 'updated' });
  mutations.next({ instance: 'fixture', revision: 1 });
  await settle();
  requests[0].request.next({ kind: 'links', links: [link('before', 'before')], linkErrors: 0 });
  requests[0].request.complete();
  await settle();
  assert.equal(cache.writes.length, 0);
  assert.equal(cache.records.size, 0);
});

test('an uninitialized fallback never writes or reuses an empty-instance cache entry', async () => {
  const { app, requests, cache } = mountApp();
  app.graphMutationInstance = '';
  app.graphMutationRevision = 0;
  app.api.graphMutations = () => rxjs.of(null);
  app.ngOnInit();
  await new Promise(resolve => setTimeout(resolve, 2100));
  assert.equal(requests.length, 1);
  completeStream(requests[0].request, [page('uninitialized')]);
  await settle();
  assert.equal(cache.writes.length, 0);
  assert.equal(cache.records.size, 0);

  const second = mountApp();
  second.app.graphMutationInstance = '';
  second.app.graphMutationRevision = 0;
  second.app.ringCache = cache;
  second.app.api.graphMutations = () => rxjs.of(null);
  second.app.ngOnInit();
  await new Promise(resolve => setTimeout(resolve, 2100));
  assert.equal(second.requests.length, 1);
  assert.equal(second.app.graph().pages.length, 0);
});

test('Ring reuses a cached graph without calling GBrain and refresh deletes then reloads it', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  assert.equal(requests.length, 1);
  completeStream(requests[0].request);
  await settle();
  assert.equal(cache.writes.length, 1);

  await app.load();
  assert.equal(requests.length, 1);
  assert.equal(app.graph().pages[0].slug, 'a');
  assert.equal(app.linksLoaded(), true);
  assert.equal(app.loading(), false);
  assert.equal(cache.reads.length, 2);

  await app.refreshGraph();
  assert.equal(cache.clears, 1);
  assert.equal(requests.length, 2);
  completeStream(requests[1].request, [page('fresh')], [link('fresh', 'fresh')]);
  await settle();
  assert.equal(app.graph().pages[0].slug, 'fresh');
  assert.equal(cache.writes.length, 2);
});

test('Ring caches each type and date request independently', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('all')]);
  await settle();
  app.type.set('note');
  await app.load();
  assert.equal(requests.length, 2);
  completeStream(requests[1].request, [page('note')]);
  await settle();
  app.type.set('All pages');
  await app.load();
  assert.equal(requests.length, 2);
  assert.equal(app.graph().pages[0].slug, 'all');
  assert.notEqual(cache.writes[0].key, cache.writes[1].key);
});

test('category selection and Reset view reuse previously cached Ring graphs', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('all')]);
  await settle();
  assert.equal(cache.records.size, 1);

  app.chooseType('note');
  await settle();
  assert.equal(requests.length, 2);
  completeStream(requests[1].request, [page('note')]);
  await settle();
  assert.equal(cache.records.size, 2);

  app.chooseType('All pages');
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(app.graph().pages[0].slug, 'all');

  app.chooseType('note');
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(app.graph().pages[0].slug, 'note');

  app.reset();
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(app.graph().pages[0].slug, 'all');
  assert.equal(cache.clears, 0);
  assert.equal(cache.deletions.length, 0);
});

test('identical concurrent cold Ring loads share one final graph and cache write', async () => {
  const { app, requests, cache } = mountApp();
  const first = app.load();
  const second = app.load();
  await Promise.all([first, second]);
  assert.equal(requests.length, 1);
  completeStream(requests[0].request, [page('shared')]);
  await settle();
  assert.equal(app.graph().pages[0].slug, 'shared');
  assert.equal(app.loading(), false);
  assert.equal(app.linksLoaded(), true);
  assert.equal(cache.writes.length, 1);
});

test('a mutation while Galaxy is active invalidates the Ring cache', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('before')]);
  await settle();
  app.graphView.set('galaxy');
  await app.reloadAfterMutation();
  assert.equal(cache.clears, 1);
  assert.equal(requests.length, 2);
  completeStream(requests[1].request, [page('galaxy-after')]);
  await settle();
  app.graphView.set('exact');
  await app.load();
  assert.equal(requests.length, 2);
  assert.equal(app.graph().pages[0].slug, 'galaxy-after');
});

test('refresh invalidates an active Ring stream before clearing and reloading', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  requests[0].request.next({ kind: 'pages', pages: [page('before')] });
  const refreshing = app.refreshGraph();
  await settle();
  assert.equal(requests[0].request.teardowns, 1);
  assert.equal(cache.clears, 1);
  assert.equal(requests.length, 2);
  requests[0].request.next({ kind: 'pages-done', dateField: 'updated' });
  requests[0].request.next({ kind: 'links', links: [link('before', 'before')], linkErrors: 0 });
  requests[0].request.complete();
  completeStream(requests[1].request, [page('after')]);
  await refreshing;
  await settle();
  assert.equal(app.graph().pages[0].slug, 'after');
  assert.equal(cache.records.size, 1);
  assert.equal([...cache.records.values()][0].graph.pages[0].slug, 'after');
});

test('a delayed cache write from an old load cannot repopulate refreshed data', async () => {
  const { app, requests, cache } = mountApp();
  let releaseWrite;
  cache.write = () => new Promise(resolve => { releaseWrite = resolve; });
  await app.load();
  completeStream(requests[0].request, [page('before')]);
  const refreshing = app.refreshGraph();
  await settle();
  completeStream(requests[1].request, [page('after')]);
  await refreshing;
  releaseWrite();
  await settle();
  assert.equal(app.graph().pages[0].slug, 'after');
});

test('mutation invalidates an old stream before a delayed cache clear finishes', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  requests[0].request.next({ kind: 'pages', pages: [page('before')] });
  let releaseClear;
  cache.clear = () => cache.enqueue(() => new Promise(resolve => {
    releaseClear = () => { cache.clears++; cache.records.clear(); resolve(); };
  }));
  const reloading = app.reloadAfterMutation();
  await settle();
  assert.equal(requests[0].request.teardowns, 1);
  requests[0].request.next({ kind: 'pages-done', dateField: 'updated' });
  requests[0].request.next({ kind: 'links', links: [link('before', 'before')], linkErrors: 0 });
  requests[0].request.complete();
  assert.equal(cache.writes.length, 0);
  releaseClear();
  await reloading;
  assert.equal(requests.length, 2);
  completeStream(requests[1].request, [page('after')]);
  await settle();
  assert.equal(app.graph().pages[0].slug, 'after');
  assert.equal(cache.writes.length, 1);
  assert.equal(cache.writes[0].graph.pages[0].slug, 'after');
});

test('a filter load waits for an in-progress refresh clear instead of reading stale data', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('before')]);
  await settle();
  let releaseClear;
  cache.clear = () => cache.enqueue(() => new Promise(resolve => {
    releaseClear = () => { cache.clears++; cache.records.clear(); resolve(); };
  }));
  const refreshing = app.refreshGraph();
  await settle();
  app.type.set('note');
  const filtered = app.load();
  await settle();
  assert.equal(requests.length, 1);
  releaseClear();
  await Promise.all([refreshing, filtered]);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].type, 'note');
  completeStream(requests[1].request, [page('fresh-note')]);
  await settle();
  assert.equal(app.graph().pages[0].slug, 'fresh-note');
});

test('Ring does not cache a completed stream with link lookup failures', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  const stream = requests[0].request;
  stream.next({ kind: 'pages', pages: [page('partial')] });
  stream.next({ kind: 'pages-done', dateField: 'updated' });
  stream.next({ kind: 'links', links: [], linkErrors: 1 });
  stream.complete();
  await settle();
  assert.equal(cache.writes.length, 0);
  assert.equal(app.graph().linkErrors, 1);
  await app.load();
  assert.equal(requests.length, 2);
});

test('an ordinary filter load preserves a completed queued cache write', async () => {
  const { app, cache } = mountApp();
  const allKey = JSON.stringify({ type: 'All pages', start: '', end: '', field: 'updated' });
  const noteKey = JSON.stringify({ type: 'note', start: '', end: '', field: 'updated' });
  const allGraph = { pages: [page('all')], links: [], linkErrors: 0 };
  const noteGraph = { pages: [page('note')], links: [], linkErrors: 0 };
  let releaseFirstWrite;
  cache.writeGate = new Promise(resolve => { releaseFirstWrite = resolve; });
  const firstWrite = cache.write(allKey, allGraph);
  await settle();
  cache.writeGate = undefined;
  const secondWrite = cache.write(noteKey, noteGraph);
  const loading = app.load();
  releaseFirstWrite();
  await Promise.all([firstWrite, secondWrite, loading]);
  assert.equal(cache.records.get(noteKey)?.graph.pages[0].slug, 'note');
});

test('an explicit graph retry invalidates the previous cached snapshot before reloading', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('old')]);
  await settle();
  assert.equal(cache.records.size, 1);
  await app.retryGraph();
  assert.equal(cache.records.size, 0);
  assert.equal(requests.length, 2);
  requests[1].request.error(new Error('offline'));
  await app.load();
  assert.equal(requests.length, 3);
});

test('a direct Markdown save invalidates Ring before refreshing the inspector', async () => {
  const { app, cache } = mountApp();
  const target = { slug: 'fixture/page', sourceId: 'brain' };
  app.reviewing.set(target);
  app.detail.set({ page: target, revision: 'r1' });
  app.draft.set('---\ntitle: Updated\n---\nBody');
  app.editBusy.set(false);
  app.deleting.set(false);
  app.api.savePageMarkdown = () => rxjs.of(undefined);
  app.select = () => {};
  app.saveEdit();
  await settle();
  assert.equal(cache.clears, 1);
});

test('a verified Orphans link invalidates Ring before reloading', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('before')]);
  await settle();
  app.detail.set({ page: { slug: 'other', sourceId: 'brain' }, deletedAt: undefined });
  app.reloadConnections = () => { throw new Error('unrelated inspector should not reload'); };
  app.orphanLinkVerified({ from: { slug: 'a', sourceId: 'brain' }, to: { slug: 'b', sourceId: 'brain' } });
  await settle();
  assert.equal(cache.clears, 1);
  assert.equal(requests.length, 2);
});

test('a verified manual Project Link invalidates Ring through the shared graph revision', async () => {
  const { app, requests, cache } = mountApp();
  const mutations = new rxjs.Subject();
  app.api.graphMutations = () => mutations;
  app.api.linkCandidate = () => rxjs.of({ id: 'candidate', state: 'linked' });
  app.discoveryScan.set({ id: 'scan', state: 'done', candidates: [{ id: 'candidate', state: 'review' }] });
  app.ngOnInit();
  mutations.next({ revision: 0, instance: 'fixture' });
  await settle();
  completeStream(requests[0].request, [page('before')]);
  await settle();
  app.linkCandidate('candidate');
  mutations.next({ revision: 1, instance: 'fixture' });
  await settle();
  assert.equal(cache.clears, 1);
  assert.equal(requests.length, 2);
  app.api.linkCandidate = () => rxjs.of({ id: 'candidate', state: 'duplicate' });
  app.discoveryScan.set({ id: 'scan', state: 'done', candidates: [{ id: 'candidate', state: 'review' }] });
  app.linkCandidate('candidate');
  await settle();
  assert.equal(cache.clears, 1);
});

test('a discovery write on an unopened candidate page invalidates through the shared revision', async () => {
  const { app, cache } = mountApp();
  const mutations = new rxjs.Subject();
  app.api.graphMutations = () => mutations;
  app.ngOnInit();
  mutations.next({ revision: 0, instance: 'fixture' });
  await settle();
  assert.equal(cache.clears, 0);
  mutations.next({ revision: 1, instance: 'fixture' });
  await settle();
  assert.equal(cache.clears, 1);
});

test('an overlapping retry cannot be overwritten by the older stream', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  const older = requests[0].request;
  older.next({ kind: 'pages', pages: [page('old')] });
  older.next({ kind: 'pages-done', dateField: 'updated' });
  let releaseDelete;
  cache.delete = () => cache.enqueue(() => new Promise(resolve => { releaseDelete = resolve; }));
  const retrying = app.retryGraph();
  await settle();
  assert.equal(requests[0].request.teardowns, 1);
  older.next({ kind: 'links', links: [link('old', 'old')], linkErrors: 0 });
  older.complete();
  assert.equal(cache.writes.length, 0);
  releaseDelete();
  await retrying;
  assert.equal(requests.length, 2);
  requests[1].request.error(new Error('latest retry failed'));
  await app.load();
  assert.equal(requests.length, 3);
  assert.equal(cache.records.size, 0);
});

test('returning to Ring after a mutation reloads instead of displaying the old graph', async () => {
  const { app, requests, cache } = mountApp();
  app.activeTab.set('exact');
  await app.load();
  completeStream(requests[0].request, [page('before')]);
  await settle();
  app.activeTab.set('orphans');
  app.orphanLinkVerified({ from: { slug: 'a', sourceId: 'brain' }, to: { slug: 'b', sourceId: 'brain' } });
  await settle();
  assert.equal(cache.clears, 1);
  app.activateTab('exact');
  await settle();
  assert.equal(requests.length, 3);
  assert.equal(app.graph().pages.length, 0);
});

test('Ring never caches a partial or failed stream', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  requests[0].request.next({ kind: 'pages', pages: [page('partial')] });
  requests[0].request.error(new Error('offline'));
  await settle();
  assert.equal(cache.writes.length, 0);
  assert.equal(app.graph().pages.length, 0);
  await app.load();
  assert.equal(requests.length, 2);
});

test('A late cache read cannot replace a newer Ring request', async () => {
  const { app, requests, cache } = mountApp();
  let releaseRead;
  cache.read = key => key.includes('All pages')
    ? new Promise(resolve => { releaseRead = () => resolve({ key: 'old', graph: { pages: [page('old')], links: [], linkErrors: 0 }, savedAt: 1 }); })
    : Promise.resolve(undefined);
  const first = app.load();
  app.type.set('note');
  const second = app.load();
  await settle();
  assert.equal(requests.length, 1);
  completeStream(requests[0].request, [page('new')]);
  await second;
  releaseRead();
  await first;
  assert.equal(app.graph().pages[0].slug, 'new');
});

test('Ring lays out only after completion while graph metadata updates per batch', async () => {
  const { app, requests, layouts } = mountApp();
  await app.load();
  assert.equal(requests[0].kind, 'stream');
  const stream = requests[0].request;
  app.layout();
  assert.equal(layouts.length, 0);

  stream.next({ kind: 'pages', pages: [page('a')] });
  app.layout();
  assert.equal(app.graph().pages.length, 1);
  assert.equal(layouts.length, 0);
  stream.next({ kind: 'pages', pages: [page('b')] });
  stream.next({ kind: 'pages-done', dateField: 'updated' });
  stream.next({ kind: 'links', links: [link('a', 'b')], linkErrors: 0 });
  app.layout();
  assert.equal(app.graph().pages.length, 2);
  assert.equal(app.graph().links.length, 1);
  assert.equal(layouts.length, 0);

  stream.next({ kind: 'links', links: [link('b', 'a')], linkErrors: 1 });
  stream.complete();
  assert.deepEqual(JSON.parse(JSON.stringify(app.graph().pages.map(page => page.slug))), ['a', 'b']);
  assert.deepEqual(JSON.parse(JSON.stringify(app.graph().links.map(edge => [edge.from, edge.to]))), [['a', 'b'], ['b', 'a']]);
  assert.equal(app.graph().linkErrors, 1);
  assert.equal(app.loading(), false);
  assert.equal(app.loadingRemaining(), false);
  assert.equal(app.linksLoading(), false);
  assert.equal(app.linksLoaded(), true);
  app.layout();
  assert.deepEqual(JSON.parse(JSON.stringify(layouts)), [{ pages: 2, knownLinks: 2, links: 0 }]);
});

test('Ring updates type and counter metadata per batch without laying out partial data', async () => {
  const { app, requests, layouts } = mountApp();
  await app.load();
  const stream = requests[0].request;
  const project = { ...page('project'), type: 'project' };

  stream.next({ kind: 'pages', pages: [page('a'), project] });
  assert.deepEqual(JSON.parse(JSON.stringify(app.categories())), ['All pages', 'note', 'project']);
  assert.equal(app.graph().pages.length, 2);
  assert.equal(app.graph().links.length, 0);
  assert.equal(app.shown().pages.length, 2);
  app.layout();
  assert.equal(layouts.length, 0);

  stream.next({ kind: 'pages', pages: [page('b')] });
  assert.equal(app.graph().pages.length, 3);
  assert.equal(app.shown().pages.length, 3);
  app.layout();
  assert.equal(layouts.length, 0);

  stream.next({ kind: 'pages-done', dateField: 'updated' });
  stream.next({ kind: 'links', links: [link('a', 'project'), link('project', 'b')], linkErrors: 0 });
  assert.equal(app.graph().pages.length, 3);
  assert.equal(app.graph().links.length, 2);
  app.layout();
  assert.equal(layouts.length, 0);

  stream.complete();
  assert.equal(app.graph().pages.length, 3);
  assert.equal(app.graph().links.length, 2);
  app.layout();
  assert.equal(layouts.length, 1);
});

test('Ring retains every edge in a dense link batch', async () => {
  const { app, requests } = mountApp();
  await app.load();
  const stream = requests[0].request;
  stream.next({ kind: 'pages', pages: [page('a'), page('b')] });
  stream.next({ kind: 'pages-done', dateField: 'updated' });
  const edges = Array.from({ length: 150_000 }, (_, index) =>
    link(`page-${index}`, `page-${(index + 1) % 150_000}`));
  stream.next({ kind: 'links', links: edges, linkErrors: 0 });
  stream.complete();
  assert.equal(app.graph().links.length, edges.length);
  assert.equal(app.graph().links[0].from, 'page-0');
  assert.equal(app.graph().links.at(-1).to, 'page-0');
  assert.equal(app.linksLoaded(), true);
  assert.equal(app.error(), '');
});

test('an empty complete stream finishes with an empty layout', async () => {
  const { app, requests, layouts } = mountApp();
  await app.load();
  requests[0].request.next({ kind: 'pages-done', dateField: 'updated' });
  requests[0].request.complete();
  assert.equal(app.loading(), false);
  assert.equal(app.linksLoading(), false);
  assert.equal(app.linksLoaded(), true);
  app.layout();
  assert.deepEqual(JSON.parse(JSON.stringify(layouts)), [{ pages: 0, knownLinks: 0, links: 0 }]);
});

test('a failed Ring stream clears partial metadata and can be retried', async () => {
  const { app, requests, layouts } = mountApp();
  await app.load();
  requests[0].request.next({ kind: 'pages', pages: [page('a')] });
  requests[0].request.next({ kind: 'pages-done', dateField: 'updated' });
  requests[0].request.next({ kind: 'links', links: [link('a', 'a')], linkErrors: 0 });
  requests[0].request.error(new Error('offline'));
  assert.equal(app.graph().pages.length, 0);
  assert.equal(app.graph().links.length, 0);
  assert.equal(app.loading(), false);
  assert.equal(app.linksLoading(), false);
  assert.match(app.error(), /complete graph/);
  app.layout();
  assert.equal(layouts.length, 0);
  await app.load();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].kind, 'stream');
});

test('refreshing Ring cancels the previous stream request', async () => {
  const { app, requests } = mountApp();
  await app.load();
  assert.equal(requests[0].request.teardowns ?? 0, 0);
  await app.load(true);
  assert.equal(requests[0].request.teardowns, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].kind, 'stream');
});

test('Retry links reloads the buffered Ring stream', async () => {
  const { app, requests } = mountApp();
  await app.load();
  requests[0].request.next({ kind: 'pages', pages: [page('a')] });
  requests[0].request.next({ kind: 'pages-done', dateField: 'updated' });
  requests[0].request.next({ kind: 'links', links: [], linkErrors: 1 });
  requests[0].request.complete();
  await app.retryLinks();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].kind, 'stream');
  assert.equal(app.linksLoaded(), false);
  assert.equal(app.linksLoading(), true);
});

test('live counters read received graph data rather than the deferred layout', () => {
  const template = readFileSync(new URL('./app.html', import.meta.url), 'utf8');
  const styles = readFileSync(new URL('./app.css', import.meta.url), 'utf8');
  assert.match(template, /graph\(\)\.pages\.length \}\} NODES · \{\{ graph\(\)\.links\.length \}\} LINKS/);
  assert.match(template, /category === type\(\).*?shown\(\)\.pages\.length/);
  assert.doesNotMatch(template, /layout\(\)\.nodes\.length \}\} NODES/);
  assert.match(styles, /@media\(max-width:620px\).*?\.canvas-top \.canvas-meta\{display:inline\}/);
});

test('Galaxy refresh evicts the current shared graph before reloading', async () => {
  const { app, requests, cache } = mountApp();
  app.graphView.set('galaxy');
  await app.refreshGraph();
  assert.equal(cache.clears, 1);
  assert.equal(requests.length, 1);
});

test('Galaxy graph retry evicts the current shared graph before reloading', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('before')]);
  await settle();
  app.graphView.set('galaxy');
  await app.retryGraph();
  assert.equal(cache.records.size, 0);
  assert.equal(requests.length, 2);
});

test('Galaxy link retry invalidates the previous shared graph before an explicit reload', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('before')], [link('before', 'before')]);
  await settle();
  app.graphView.set('galaxy');
  app.linksLoaded.set(false);
  const retrying = app.retryLinks();
  await settle();
  assert.equal(cache.records.size, 0);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].kind, 'links');
  requests[1].request.next({ links: [link('after', 'after')], linkErrors: 0 });
  requests[1].request.complete();
  await retrying;
  assert.equal(app.graph().links[0].from, 'after');
});

test('Galaxy reuses a complete cached Ring graph without reloading pages or links', async () => {
  const { app, requests, cache } = mountApp();
  await app.load();
  completeStream(requests[0].request, [page('cached')], [link('cached', 'cached')]);
  await settle();
  assert.equal(cache.records.size, 1);

  app.graphView.set('galaxy');
  await app.load();
  assert.equal(requests.length, 1);
  assert.equal(app.graph().pages[0].slug, 'cached');
  assert.equal(app.graph().links.length, 1);
  assert.equal(app.linksLoaded(), true);
  assert.equal(app.linksLoading(), false);
  assert.equal(app.loadingRemaining(), false);
  assert.equal(cache.reads.length, 2);
});

test('Ring reuses a complete graph first loaded by Galaxy', async () => {
  const { app, requests, cache } = mountApp();
  app.graphView.set('galaxy');
  await app.load();
  assert.equal(requests.length, 1);
  completeStream(requests[0].request, [page('galaxy')], [link('galaxy', 'galaxy')]);
  await settle();
  assert.equal(cache.records.size, 1);
  assert.equal(cache.writes.length, 1);

  app.graphView.set('exact');
  await app.load();
  assert.equal(requests.length, 1);
  assert.equal(app.graph().pages[0].slug, 'galaxy');
  assert.equal(app.graph().links.length, 1);
  assert.equal(app.linksLoaded(), true);
  assert.equal(app.linksLoading(), false);
  assert.equal(cache.reads.length, 2);
});

test('Galaxy keeps its progressive graph stream', async () => {
  const { app, requests } = mountApp();
  app.graphView.set('galaxy');
  await app.load();
  assert.equal(requests[0].kind, 'stream');
  const stream = requests[0].request;
  stream.next({ kind: 'pages', pages: [page('a')] });
  assert.equal(app.graph().pages.length, 1);
  assert.equal(app.loadingRemaining(), true);
  stream.next({ kind: 'pages-done', dateField: 'updated' });
  stream.next({ kind: 'links', links: [link('a', 'a')], linkErrors: 0 });
  assert.equal(app.graph().links.length, 1);
  stream.complete();
  assert.equal(app.linksLoaded(), true);
});
