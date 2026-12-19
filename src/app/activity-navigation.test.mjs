import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ChangeDetectionStrategy, computed, signal } from '@angular/core';
import * as rxjs from 'rxjs';
import ts from 'typescript';

const readSource = file => readFileSync(new URL(file, import.meta.url), 'utf8');

function transpile(file) {
  return ts.transpileModule(readSource(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText;
}

function mountActivity() {
  const requests = [];
  const selectedDates = [];
  class BrainApi {}
  class DestroyRef {}
  const modules = {
    '@angular/core': {
      ChangeDetectionStrategy, computed, signal,
      Component: () => component => component,
      DestroyRef,
      inject: token => new Map([
        [BrainApi, {
          pageActivity(range) {
            const request = new rxjs.Subject();
            requests.push({ range, request });
            return request;
          },
        }],
        [DestroyRef, { onDestroy() {} }],
      ]).get(token),
      input: { required: () => signal(() => {}) },
      output: () => ({ emit: date => selectedDates.push(date) }),
    },
    './brain-api': { BrainApi },
    '@angular/forms': { FormsModule: class FormsModule {} },
  };
  const exports = {};
  runInNewContext(transpile('./activity.ts'), { exports, require: name => modules[name] });
  const component = new exports.Activity();
  component.start.set('2026-12-01');
  component.end.set('2026-12-03');
  component.ngOnInit();
  requests[0].request.next([
    { date: '2026-12-01', counts: [{ type: 'note', count: 1 }] },
    { date: '2026-12-02', counts: [{ type: 'project', count: 2 }] },
    { date: '2026-12-03', counts: [] },
  ]);
  requests[0].request.complete();
  return { component, selectedDates };
}

test('selecting an Activity bar emits its exact UTC date', () => {
  const { component, selectedDates } = mountActivity();
  component.selectDay(1);
  assert.deepEqual(selectedDates, ['2026-12-02']);
  assert.equal(component.selected(), 1);
});

function mountApp() {
  const requests = [];
  class BrainApi {}
  class DestroyRef {}
  class Injector {}
  const window = {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  const modules = {
    '@angular/core': {
      ChangeDetectionStrategy, computed, signal,
      Component: () => component => component,
      DestroyRef, Injector,
      inject: token => new Map([
        [BrainApi, {
          graphStream(type, range) {
            const request = new rxjs.Subject();
            requests.push({ type, range, request });
            return request;
          },
        }],
        [DestroyRef, { onDestroy() {} }],
        [Injector, {}],
      ]).get(token),
      viewChild: Object.assign(() => () => null, { required: () => () => null }),
      afterNextRender(callback) { callback(); },
    },
    '@angular/common': {},
    '@angular/forms': {},
    rxjs,
    './brain-api': { BrainApi },
    './settings': { LIGHT_ACCENTS: [] },
    './inspector-history': {},
    './inspector-title': { inspectorTitle: () => '' },
    './node-colors': { createNodeColors: () => ({ get: () => '', register() {} }) },
    './connection-removal': {},
    './graph-layout': { arrangeGraph: () => ({}) },
  };
  const exports = {};
  const focused = [];
  const scrolled = [];
  const tab = {
    focus: options => focused.push(options),
    scrollIntoView: options => scrolled.push(options),
  };
  const document = { querySelector: selector => selector === '#tab-exact' ? tab : null };
  runInNewContext(transpile('./app.ts'), {
    exports, require: name => modules[name] ?? {}, window, document,
    localStorage: { getItem: () => null }, location: { protocol: 'http:', hostname: 'localhost' },
  });
  const app = Object.create(exports.App.prototype);
  app.api = {
    graphStream(type, range) {
      const request = new rxjs.Subject();
      requests.push({ type, range, request });
      return request;
    },
  };
  for (const [name, initial] of Object.entries({
    activeTab: 'activity', focusedTab: 'activity', graphView: 'exact',
    startDate: '2026-11-01', endDate: '2026-11-30', dateField: 'updated',
    type: 'All pages', scale: 2, loading: true, loadingRemaining: true,
    dateError: false, supportsCreatedDate: false,
    linksLoaded: true, linksLoading: true, linksError: 'old error', error: 'old error',
    graph: { pages: [{ slug: 'old' }], links: [{ from: 'old', to: 'old' }], linkErrors: 1 },
    selected: 'old', detail: {}, detailLoading: true, focused: true,
  })) {
    app[name] = signal(initial);
  }
  app.exactRange = {};
  app.activeFilter = { type: 'All pages', range: {} };
  app.nodeColors = { register() {} };
  app.availableTypes = signal([]);
  app.clearSelection = () => { app.selected.set(null); app.detail.set(null); app.detailLoading.set(false); };
  return { app, requests, focused, scrolled };
}

test('an Activity date opens Ring view and reloads pages created on that one UTC day', () => {
  const { app, requests, focused, scrolled } = mountApp();
  app.showActivityDate('2026-12-02');
  assert.equal(app.activeTab(), 'exact');
  assert.equal(app.focusedTab(), 'exact');
  assert.equal(app.graphView(), 'exact');
  assert.equal(app.startDate(), '2026-12-02');
  assert.equal(app.endDate(), '2026-12-02');
  assert.equal(app.dateField(), 'created');
  assert.equal(app.scale(), 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].type, 'All pages');
  assert.deepEqual({ ...requests[0].range }, { start: '2026-12-02', end: '2026-12-02', field: 'created' });
  assert.deepEqual(JSON.parse(JSON.stringify(app.graph())), { pages: [], links: [], linkErrors: 0 });
  assert.equal(focused.length, 1);
  assert.equal(focused[0].preventScroll, true);
  assert.equal(scrolled.length, 1);
  assert.equal(scrolled[0].block, 'start');
});

test('the Activity template wires bar selection to the parent date handoff', () => {
  const activity = readSource('./activity.html');
  const app = readSource('./app.html');
  assert.match(activity, /\(click\)="selectDay\(i\)"/);
  assert.match(app, /<atlas-activity[^>]*\(dateSelected\)="showActivityDate\(\$event\)"/);
});
