import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ChangeDetectionStrategy, computed, signal, untracked } from '@angular/core';
import * as rxjs from 'rxjs';
import ts from 'typescript';

const source = readFileSync(new URL('./orphans.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
});
const paginationSource = readFileSync(new URL('./orphan-pagination.ts', import.meta.url), 'utf8');
const pagination = {};
runInNewContext(ts.transpileModule(paginationSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: pagination });

function mountOrphans({ fetch, listeners = {} } = {}) {
  const requests = [];
  const socket = {
    call(op, query) {
      assert.equal(op, 'orphans.list');
      return new rxjs.Observable(subscriber => {
        const request = { query, subscriber, cancelled: false };
        requests.push(request);
        return () => { request.cancelled = true; };
      });
    },
  };
  class AtlasSocket {}
  class DestroyRef {}
  class Toasts {}
  let activate;
  let afterRender;
  let resize;
  const document = { activeElement: null };
  const window = { innerHeight: 400, scrollY: 0, addEventListener() {}, removeEventListener() {} };
  const rect = (height, top) => ({ getBoundingClientRect: () => ({ height, top }) });
  const refs = [
    rect(0, 60), rect(140, 60),
    { ...rect(0, 200), getClientRects: () => [{}], contains: element => typeof element?.row === 'number' },
    { focus: options => { document.activeElement = refs[3]; document.focusOptions = options; } },
  ];
  let nextRef = 0;
  let renderedRows = [];
  class ResizeObserver {
    constructor(callback) { resize = callback; }
    observe() {}
    disconnect() {}
  }
  const modules = {
    '@angular/core': {
      ChangeDetectionStrategy, computed, signal, untracked, DestroyRef, Component: () => component => component,
      inject: token => new Map([
        [AtlasSocket, socket],
        [DestroyRef, { onDestroy() {} }],
        [Toasts, { success() {}, error: (message, recovery) => recovery.set(message) }],
      ]).get(token),
      input: { required: () => signal(true) }, output: () => ({ emit() {} }), effect: effect => { activate = effect; },
      afterRenderEffect: effect => { afterRender = effect; },
      viewChild: () => { const nativeElement = refs[nextRef++]; return () => ({ nativeElement }); },
      viewChildren: () => () => renderedRows.map(nativeElement => ({ nativeElement })),
    },
    '@angular/core/rxjs-interop': { takeUntilDestroyed: () => stream => stream },
    './atlas-socket': { AtlasSocket },
    './toasts': { Toasts },
    './orphan-pagination': pagination,
    rxjs,
  };
  const exports = {};
  runInNewContext(outputText, {
    exports, require: name => modules[name], location: { protocol: 'http:', hostname: 'localhost' },
    window, document, ResizeObserver, fetch, AbortSignal, crypto: { randomUUID: () => 'test-id' },
  });
  const component = new exports.Orphans();
  for (const [name, listener] of Object.entries(listeners)) {
    if (component[name]) component[name].emit = listener;
  }
  activate();
  return {
    component, requests, document, window, refreshButton: refs[3],
    fit: () => resize(),
    render(heights) {
      renderedRows = heights.map((_, index) => ({
        children: [rect(20), { getBoundingClientRect: () => ({ height: heights[index] }) }],
        contains: element => element?.row === index,
      }));
      afterRender(() => {});
    },
  };
}

test('Orphans starts with the default scope and rapid toggles discard late results and errors', () => {
  const { component, requests } = mountOrphans();
  const result = slug => ({ state: 'complete', pages: [{ slug, source_id: 'brain', type: 'note' }] });
  assert.equal(component.includeExcluded(), false);
  assert.equal(requests[0].query, undefined);
  requests[0].subscriber.next(result('notes/default'));
  component.openEditor(component.list().pages[0]);

  component.setIncludeExcluded(true);
  assert.equal(component.includeExcluded(), true);
  assert.equal(requests[0].cancelled, true);
  assert.equal(requests[1].query.include_pseudo, 'true');
  assert.equal(component.list(), null);
  assert.equal(component.editor(), null);

  component.setIncludeExcluded(false);
  component.setIncludeExcluded(true);
  assert.equal(requests[1].cancelled, true);
  assert.equal(requests[2].query, undefined);
  assert.equal(requests[2].cancelled, true);
  requests[1].subscriber.next(result('atoms/old'));
  requests[2].subscriber.error(new Error('Late failure'));
  assert.equal(component.list(), null);
  assert.equal(component.loading(), true);
  assert.equal(component.listError(), '');

  requests[3].subscriber.next(result('atoms/current'));
  assert.equal(requests[3].query.include_pseudo, 'true');
  assert.equal(component.list().pages[0].slug, 'atoms/current');
  assert.equal(component.loading(), false);
});

const page = (slug, type = 'note', source_id = 'brain') => ({ slug, type, source_id });
const linkTypes = ['relates_to', 'mentions'];
const complete = pages => ({ state: 'complete', pages, linkTypes });
const visible = component => Array.from(
  component.pages().slice(component.pageStart(), component.pageEnd()), item => item.slug,
);

test('pagination includes group headings and makes progress with oversized rows', () => {
  const rows = [
    { type: 'note', heading: 20, body: 60 },
    { type: 'note', heading: 20, body: 40 },
    { type: 'project', heading: 25, body: 42 },
    { type: 'project', heading: 25, body: 180 },
    { type: 'project', heading: 25, body: 40 },
  ];
  assert.deepEqual(Array.from(pagination.orphanPageStarts(rows, 120)), [0, 2, 3, 4]);
  assert.deepEqual(Array.from(pagination.orphanPageStarts(rows, 190)), [0, 3, 4]);
  assert.deepEqual(Array.from(pagination.orphanPageStarts(rows, 0)), [0, 1, 2, 3, 4]);
  assert.deepEqual(Array.from(pagination.orphanPageStarts([], 120)), []);
});

test('Orphans navigates all grouped rows and keeps the focused picker row during reflow', () => {
  const { component, requests, document, window, render, fit } = mountOrphans();
  window.innerHeight = 420;
  requests[0].subscriber.next(complete([
    page('a'), page('x', 'project'), page('b'), page('c'), page('y', 'project'),
  ]));
  const heights = [80, 80, 80, 80, 80];
  render(heights);
  assert.deepEqual(visible(component), ['a', 'b']);
  component.changePage(-1);
  assert.deepEqual(visible(component), ['a', 'b']);
  const next = { focus() { document.activeElement = next; } };
  component.changePage(1, next);
  assert.equal(document.activeElement, next);
  assert.deepEqual(visible(component), ['c', 'x']);
  component.changePage(1);
  assert.deepEqual(visible(component), ['y']);
  component.changePage(1);
  assert.deepEqual(visible(component), ['y']);
  component.changePage(-1);
  assert.deepEqual(visible(component), ['c', 'x']);

  component.openEditor(component.pages()[3]);
  document.activeElement = { row: 3 };
  heights[3] = 330;
  fit();
  assert.deepEqual(visible(component), ['x']);
  assert.equal(component.editor().slug, 'x');
  window.innerHeight = 600;
  fit();
  assert.deepEqual(visible(component), ['x']);
  heights[3] = 80;
  fit();
  assert.ok(visible(component).includes('x'));
  window.innerHeight = 230;
  fit();
  assert.deepEqual(visible(component), ['x']);
});

test('failed refreshes preserve the current page and refreshed results retain the source-qualified anchor', () => {
  const { component, requests, render } = mountOrphans();
  const pages = [page('a'), page('b'), page('same'), page('same', 'note', 'other'), page('e')];
  requests[0].subscriber.next(complete(pages));
  render([80, 80, 80, 80, 80]);
  component.changePage(1);
  component.rememberRow(3);
  component.refresh();
  requests[1].subscriber.error(new Error('offline'));
  assert.deepEqual(visible(component), ['same', 'same']);
  assert.equal(component.stale(), true);
  component.refresh();
  requests[2].subscriber.next({ state: 'unavailable', message: 'Unavailable', pages: [] });
  assert.equal(component.pageIndex(), 1);
  assert.equal(component.listError(), 'Unavailable');

  component.refresh();
  requests[3].subscriber.next(complete([pages[2], pages[4], pages[3]]));
  render([80, 80, 80]);
  assert.equal(component.pages()[component.pageStart()].source_id, 'other');
  assert.equal(component.stale(), false);
  component.setIncludeExcluded(true);
  requests[4].subscriber.next(complete(pages));
  render([80, 80, 80, 80, 80]);
  assert.deepEqual(visible(component), ['a', 'b']);
});

test('verified linking can remove the last result and returns picker focus to refresh', async () => {
  const { component, requests, document, refreshButton, render } = mountOrphans({
    fetch: async () => ({ ok: true, json: async () => ({ state: 'linked' }) }),
  });
  const pages = [page('a'), page('b'), page('c')];
  requests[0].subscriber.next(complete(pages));
  render([80, 80, 80]);
  component.changePage(1);
  component.openEditor(pages[2]);
  component.selected.set(page('target'));
  document.activeElement = { row: 2 };
  await component.addLink();
  assert.equal(document.activeElement, refreshButton);
  assert.equal(document.focusOptions.preventScroll, true);
  assert.equal(component.editor(), null);
  requests[1].subscriber.next(complete(pages.slice(0, 2)));
  render([80, 80]);
  assert.deepEqual(visible(component), ['a', 'b']);
  assert.equal(component.pageIndex(), 0);
  assert.equal(component.stale(), false);
});

for (const state of ['partial', 'unavailable', 'transport error', 'complete']) {
  test(`remaining expanded rows can link after repeated ${state} refreshes following a verified write`, async () => {
    const writes = [];
    const { component, requests, render } = mountOrphans({
      fetch: async (_url, { body }) => {
        writes.push(JSON.parse(body));
        return { ok: true, json: async () => ({ state: 'linked' }) };
      },
    });
    const first = page('notes/first');
    const twin = page(first.slug, first.type, 'other');
    const second = page('notes/second');
    const target = page('projects/target');
    const snapshot = { ...complete([first, twin, second]), total: 3, excluded: null, writable: true };
    const warning = {
      partial: 'GBrain did not complete the orphan scan. Refresh to try again.',
      unavailable: 'GBrain could not return a valid islanded orphan listing.',
      'transport error': 'Could not load orphans from GBrain.',
      complete: 'The refreshed GBrain scan still includes a linked page.',
    }[state];
    const failRefresh = ({ subscriber }) => {
      if (state === 'transport error') {
        subscriber.error(new Error('offline'));
        return;
      }
      const result = state === 'complete' ? snapshot : {
        state, message: warning, pages: state === 'partial' ? [first] : [],
        total: state === 'partial' ? 12 : null, excluded: null, writable: true, linkTypes,
      };
      subscriber.next(result);
      subscriber.complete();
    };
    component.setIncludeExcluded(true);
    requests[1].subscriber.next(snapshot);
    requests[1].subscriber.complete();
    component.openEditor(first);
    component.selected.set(target);
    await component.addLink();

    assert.equal(component.loading(), true);
    assert.deepEqual(Array.from(component.pages()), [twin, second]);
    component.openEditor(second);
    assert.equal(component.editor(), null);

    assert.equal(requests[2].query.include_pseudo, 'true');
    failRefresh(requests[2]);
    assert.equal(component.loading(), false);
    assert.equal(component.linkDisabled(), false);
    component.refresh();
    failRefresh(requests[3]);
    assert.equal(requests.length, 4);
    assert.equal(component.stale(), true);
    assert.equal(component.listError(), warning);
    assert.equal(component.list().total, 3);
    assert.equal(component.list().excluded, null);
    assert.deepEqual(Array.from(component.pages()), [twin, second]);
    render([110, 110]);
    assert.equal(component.pageStarts().length, 2);
    component.changePage(1);
    assert.deepEqual(visible(component), [second.slug]);

    component.openEditor(second);
    assert.equal(component.editor(), second);
    component.selected.set(target);
    await component.addLink();
    assert.deepEqual(writes.map(({ slug, sourceId, linkType, checkOnly }) => [slug, sourceId, linkType, checkOnly]),
      [[first.slug, first.source_id, 'relates_to', false], [second.slug, second.source_id, 'relates_to', false]]);
    assert.deepEqual(Array.from(component.pages()), [twin]);
    requests[4].subscriber.next({ ...snapshot, pages: [twin], total: 1 });
    requests[4].subscriber.complete();
    assert.equal(component.stale(), false);
    assert.equal(component.listError(), '');
    assert.equal(component.pageIndex(), 0);
  });
}

test('a stale write blocks further edits after a verified link had made retained rows usable', async () => {
  const outcomes = ['linked', 'stale'];
  const { component, requests } = mountOrphans({
    fetch: async () => {
      const state = outcomes.shift();
      return { ok: state === 'linked', json: async () => ({ state, message: state }) };
    },
  });
  const [first, second, third] = ['first', 'second', 'third'].map(slug => page(slug));
  requests[0].subscriber.next(complete([first, second, third]));
  component.openEditor(first);
  component.selected.set(page('target'));
  await component.addLink();
  requests[1].subscriber.next({ state: 'partial', pages: [third], message: 'Incomplete', linkTypes });

  component.openEditor(second);
  assert.equal(component.editor(), second);
  component.selected.set(page('target'));
  await component.addLink();
  assert.equal(component.linkDisabled(), true);
  assert.equal(component.writeError(), 'stale');
  assert.deepEqual(Array.from(component.pages()), [second, third]);
  assert.equal(requests.length, 2);
});

for (const state of ['stale', 'unverified', 'lost response']) {
  test(`link safeguards remain in effect after a write reports ${state}`, async () => {
    const writes = [];
    const { component, requests } = mountOrphans({
      fetch: async (_url, { body }) => {
        writes.push(JSON.parse(body));
        if (state === 'lost response') throw new Error('offline');
        return { ok: false, json: async () => ({ state, message: state }) };
      },
    });
    const first = page('notes/first');
    const second = page('notes/second');
    requests[0].subscriber.next(complete([first, second]));
    component.openEditor(first);
    component.selected.set(page('projects/target'));
    await component.addLink();
    assert.equal(component.adding(), false);
    assert.equal(requests.length, 1);
    assert.deepEqual(Array.from(component.pages()), [first, second]);
    assert.equal(component.linkDisabled(), true);
    assert.ok(component.writeError());
    component.openEditor(second);
    assert.equal(component.editor(), state === 'stale' ? null : first);
    await component.addLink();
    assert.equal(writes.length, 1);

    if (state === 'stale') {
      assert.equal(component.stale(), true);
      assert.equal(component.pending(), null);
    } else {
      assert.equal(component.pending()?.slug, first.slug);
      component.refresh();
      component.setIncludeExcluded(true);
      assert.equal(requests.length, 1);
      assert.equal(component.includeExcluded(), false);
      await component.addLink(true);
      assert.deepEqual(writes[1], { ...writes[0], checkOnly: true });
      assert.equal(component.pending()?.slug, first.slug);
    }
  });
}

test('the selected type and slug stay locked during submission and a lost-reply check', async () => {
  const writes = [];
  const response = Promise.withResolvers();
  const { component, requests } = mountOrphans({ fetch: async (_url, { body }) => {
    writes.push(JSON.parse(body));
    return writes.length === 1 ? response.promise : { ok: false, json: async () => ({ state: 'unverified' }) };
  } });
  const from = page('notes/from');
  const target = page('projects/target');
  requests[0].subscriber.next(complete([from]));
  component.openEditor(from);
  assert.equal(component.linkType(), 'relates_to');
  component.selectLinkType('related_to');
  assert.equal(component.linkType(), 'relates_to');
  component.selectLinkType('mentions');
  component.matches.set([target]);
  component.popup.set(true);
  component.choose(target);

  const first = component.addLink();
  assert.equal(component.editorLocked(), true);
  component.selectLinkType('relates_to');
  component.search('another/slug');
  assert.equal(component.linkType(), 'mentions');
  assert.equal(component.query(), target.slug);
  response.reject(new Error('Lost response'));
  await first;
  assert.equal(component.editorLocked(), true);
  component.selectLinkType('relates_to');
  component.search('another/slug');
  await component.addLink(true);
  assert.equal(component.query(), target.slug);
  assert.equal(writes[0].linkType, 'mentions');
  assert.deepEqual(writes[1], { ...writes[0], checkOnly: true });
});

const appTemplate = readFileSync(new URL('./app.html', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('./app.ts', import.meta.url), 'utf8');
const appExports = {};
runInNewContext(ts.transpileModule(appSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
}).outputText, {
  exports: appExports,
  require: () => ({ Component: () => component => component, ChangeDetectionStrategy }),
});

function mountLinkInspector(fetch) {
  const reads = [];
  const app = Object.assign(Object.create(appExports.App.prototype), {
    api: {
      connections(target, options) {
        const stream = new rxjs.Subject();
        reads.push({ target, options, stream });
        return stream;
      },
    },
    selected: signal(null),
    detail: signal(null),
    detailLoading: signal(false),
    connectionMode: signal('connected'),
    connectionDepth: signal('2'),
    connectionDirection: signal('both'),
    connectionFilter: signal('exact'),
    connectionType: signal('relates_to'),
    connectionBusy: signal(false),
    connectionReplacing: signal(false),
    connectionError: signal(''),
    connectionIndex: signal(0),
    connections: signal(null),
    history: signal({ entries: [], cursor: -1 }),
    ringCache: { invalidate() {}, async clear() {} },
    loadGeneration: 0,
    graphRequest: undefined,
    linkRequest: undefined,
    load: async () => {},
    graphView: signal('exact'),
    type: signal('All pages'),
    exactRange: {},
    graphMutationRevision: 0,
    graphMutationInstance: 'fixture',
  });
  const listeners = {};
  const tag = appTemplate.match(/<app-orphans\b([\s\S]*?)\/>/)?.[1] ?? '';
  for (const [, event, method] of tag.matchAll(/\((\w+)\)="(\w+)\(\$event\)"/g)) {
    listeners[event] = value => app[method](value);
  }
  const { component, requests, document } = mountOrphans({ fetch, listeners });
  const from = page('notes/from');
  const to = page('projects/target');
  requests[0].subscriber.next(complete([from]));
  component.openEditor(from);
  component.selected.set(to);
  function display(row, direction) {
    const target = { slug: row.slug, sourceId: row.source_id };
    app.selected.set(target.slug);
    app.detail.set({ page: target });
    app.history.set({ entries: [...app.history().entries, target], cursor: app.history().cursor + 1 });
    app.connectionDirection.set(direction);
    app.reloadConnections();
    return target;
  }
  return { app, component, reads, from, to, display, document };
}

const linkResponse = (state, ok = state === 'linked') => ({
  ok, json: async () => ({ state }),
});

for (const [endpoint, direction] of [['from', 'outgoing'], ['to', 'incoming']]) {
  test(`verified link refreshes the ${endpoint} inspector's ${direction} Connections with its current filters`, async () => {
    const response = Promise.withResolvers();
    const inspector = mountLinkInspector(() => response.promise);
    const { app, component, display, reads } = inspector;
    const target = display(inspector[endpoint], direction);
    const detail = app.detail(), history = app.history();
    const previous = [{ slug: 'existing result' }];
    reads[0].stream.next(previous);
    const add = component.addLink();
    assert.equal(reads.length, 1);
    response.resolve(linkResponse('linked'));
    await add;

    assert.equal(reads.length, 2);
    assert.deepEqual(reads[1].target, target);
    assert.deepEqual({ ...reads[1].options }, { mode: 'connected', direction, depth: '2', linkType: 'relates_to' });
    assert.deepEqual(Array.from(app.connections()), previous);
    reads[0].stream.next([{ slug: 'late result' }]);
    const peer = inspector[endpoint === 'from' ? 'to' : 'from'];
    reads[1].stream.next([{ slug: peer.slug, source_id: peer.source_id, via: direction }]);
    reads[1].stream.complete();
    assert.deepEqual(Array.from(app.connections()), [{ slug: peer.slug, source_id: peer.source_id, via: direction }]);
    assert.equal(app.selected(), target.slug);
    assert.equal(app.detail(), detail);
    assert.equal(app.history(), history);
  });
}

for (const destination of ['same source endpoint', 'same slug different source', 'unrelated', 'loading']) {
  test(`delayed link confirmation respects navigation to ${destination}`, async () => {
    const response = Promise.withResolvers();
    const { app, component, display, from, to, reads, document } = mountLinkInspector(() => response.promise);
    display(from, 'both');
    const add = component.addLink();
    const row = destination === 'same source endpoint' ? to :
      destination === 'same slug different source' ? { ...to, source_id: 'research' } : page('notes/unrelated');
    if (destination === 'loading') app.detailLoading.set(true);
    else display(row, 'incoming');
    const focusedControl = {};
    document.activeElement = focusedControl;
    const detail = app.detail(), history = app.history();
    const previousReads = reads.length;
    response.resolve(linkResponse('linked'));
    await add;

    assert.equal(reads.length, previousReads + (destination === 'same source endpoint' ? 1 : 0));
    assert.equal(app.detail(), detail);
    assert.equal(app.history(), history);
    assert.equal(document.activeElement, focusedControl);
  });
}

test('failed and unverified writes leave Connections alone until a check confirms the link', async () => {
  const outcomes = [
    linkResponse('linked', false), linkResponse('unverified'),
    linkResponse('unverified'), linkResponse('linked'),
  ];
  const writes = [];
  const { app, component, display, to, reads } = mountLinkInspector((_url, { body }) => {
    writes.push(JSON.parse(body));
    return Promise.resolve(outcomes.shift());
  });
  display(to, 'incoming');
  const initial = [{ slug: 'existing' }];
  reads[0].stream.next(initial);
  reads[0].stream.complete();
  await component.addLink();
  await component.addLink();
  await component.addLink(true);
  assert.equal(reads.length, 1);
  assert.deepEqual(Array.from(app.connections()), initial);
  await component.addLink(true);
  assert.deepEqual(writes.slice(2), [2, 3].map(() => ({ ...writes[1], checkOnly: true })));
  assert.equal(reads.length, 2);
});

test('navigating after confirmation cancels the replacement stream', async () => {
  const { app, component, display, to, reads } = mountLinkInspector(async () => linkResponse('linked'));
  display(to, 'incoming');
  reads[0].stream.next([{ slug: 'existing result' }]);
  await component.addLink();

  const other = display(page('notes/unrelated'), 'both');
  reads[1].stream.next([{ slug: 'obsolete result' }]);
  reads[1].stream.error(new Error('Late failure'));
  reads[2].stream.next([{ slug: 'current result' }]);
  reads[2].stream.complete();
  assert.equal(app.detail().page, other);
  assert.deepEqual(Array.from(app.connections()), [{ slug: 'current result' }]);
  assert.equal(app.connectionError(), '');
});
