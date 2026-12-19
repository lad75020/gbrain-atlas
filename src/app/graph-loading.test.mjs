import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ChangeDetectionStrategy, computed, signal } from '@angular/core';
import * as rxjs from 'rxjs';
import ts from 'typescript';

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
    './graph-layout': { arrangeGraph: (pages, knownLinks, links) => {
      layouts.push({ pages: pages.length, knownLinks: knownLinks.length, links: links.length });
      return { nodes: [], edges: [], width: 1000, height: 680, viewBox: '0 0 1000 680' };
    } },
  };
  const exports = {};
  runInNewContext(transpile('./app.ts'), {
    exports, require: name => modules[name] ?? {}, window,
    document: { querySelector: () => null },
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
  app.graphRequest = undefined;
  app.linkRequest = undefined;
  return { app, requests, layouts };
}

const page = slug => ({ slug, title: slug, type: 'note' });
const link = (from, to) => ({ from, to, type: 'related_to' });

test('Ring lays out only after completion while graph metadata updates per batch', () => {
  const { app, requests, layouts } = mountApp();
  app.load();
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

test('Ring updates type and counter metadata per batch without laying out partial data', () => {
  const { app, requests, layouts } = mountApp();
  app.load();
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

test('Ring retains every edge in a dense link batch', () => {
  const { app, requests } = mountApp();
  app.load();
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

test('an empty complete stream finishes with an empty layout', () => {
  const { app, requests, layouts } = mountApp();
  app.load();
  requests[0].request.next({ kind: 'pages-done', dateField: 'updated' });
  requests[0].request.complete();
  assert.equal(app.loading(), false);
  assert.equal(app.linksLoading(), false);
  assert.equal(app.linksLoaded(), true);
  app.layout();
  assert.deepEqual(JSON.parse(JSON.stringify(layouts)), [{ pages: 0, knownLinks: 0, links: 0 }]);
});

test('a failed Ring stream clears partial metadata and can be retried', () => {
  const { app, requests, layouts } = mountApp();
  app.load();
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
  app.load();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].kind, 'stream');
});

test('refreshing Ring cancels the previous stream request', () => {
  const { app, requests } = mountApp();
  app.load();
  assert.equal(requests[0].request.teardowns ?? 0, 0);
  app.load();
  assert.equal(requests[0].request.teardowns, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].kind, 'stream');
});

test('Retry links reloads the buffered Ring stream', () => {
  const { app, requests } = mountApp();
  app.load();
  requests[0].request.next({ kind: 'pages', pages: [page('a')] });
  requests[0].request.next({ kind: 'pages-done', dateField: 'updated' });
  requests[0].request.next({ kind: 'links', links: [], linkErrors: 1 });
  requests[0].request.complete();
  app.retryLinks();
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

test('Galaxy keeps its progressive graph stream', () => {
  const { app, requests } = mountApp();
  app.graphView.set('galaxy');
  app.load();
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
