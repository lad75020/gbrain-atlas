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
    './ring-cache': { RingCache: class { async read() {} async write() {} async delete() {} async clear() {} invalidate() {} }, ringCacheKey: () => 'ring', validCachedGraph: entry => entry?.graph },
    './operations-health': { OperationsHealth: class {} },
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
    setTimeout, clearTimeout,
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
  app.ringCache = { async read() {}, async write() {}, async delete() {}, async clear() {}, invalidate() {} };
  app.api.atomDrainStatus = () => rxjs.of(null);
  app.api.stalePageRepairStatus = () => rxjs.of(null);
  app.api.graphMutations = () => rxjs.of({ instance: 'fixture', revision: 0 });
  app.graphMutationInstance = 'fixture';
  app.graphMutationRevision = 0;
  app.loadGeneration = 0;
  app.clearSelection = () => { app.selected.set(null); app.detail.set(null); app.detailLoading.set(false); };
  return { app, requests, focused, scrolled };
}

test('the source defaults to Activity and the refresh icon invalidates Ring before loading', () => {
  const source = readSource('./app.ts');
  const template = readSource('./app.html');
  assert.match(source, /activeTab = signal<AtlasTab>\('activity'\)/);
  assert.match(source, /focusedTab = signal<AtlasTab>\('activity'\)/);
  assert.match(template, /aria-label="Refresh graph"[^>]*\(click\)="refreshGraph\(\)"/);
});

test('the initial tab is Activity and startup prefetches Ring without changing focus', async () => {
  const { app, requests } = mountApp();
  app.activeTab.set('activity');
  app.focusedTab.set('activity');
  app.ngOnInit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.activeTab(), 'activity');
  assert.equal(app.focusedTab(), 'activity');
  assert.equal(app.graphView(), 'exact');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].type, 'All pages');
});

test('an Activity date opens Ring view and reloads pages created on that one UTC day', async () => {
  const { app, requests, focused, scrolled } = mountApp();
  await app.showActivityDate('2026-12-02');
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

test('hovering an Activity bar shows its exact counts in the bottom type legend', () => {
  const { component, selectedDates } = mountActivity();
  assert.equal(component.legendCount('note'), null);
  component.hoverDay(0);
  assert.equal(component.legendCount('note'), 1);
  assert.equal(component.legendCount('project'), 0);
  component.hoverDay(1);
  assert.equal(component.legendCount('note'), 0);
  assert.equal(component.legendCount('project'), 2);
  assert.deepEqual(selectedDates, []);
  component.clearHover();
  assert.equal(component.legendCount('note'), null);
  assert.equal(component.legendCount('project'), null);
});

test('a zero-count day leaves every type at zero in the hovered legend', () => {
  const { component } = mountActivity();
  component.hoverDay(2);
  assert.equal(component.legendCount('note'), 0);
  assert.equal(component.legendCount('project'), 0);
});

test('the Activity template wires bar selection to the parent date handoff', () => {
  const activity = readSource('./activity.html');
  const app = readSource('./app.html');
  assert.match(activity, /\(click\)="selectDay\(i\)"/);
  assert.match(activity, /\(pointerenter\)="hoverDay\(i\)"/);
  assert.match(activity, /\(pointerleave\)="clearHover\(\)"/);
  assert.match(activity, /\(focus\)="hoverDay\(i\)"/);
  assert.match(activity, /\(blur\)="clearHover\(\)"/);
  assert.match(activity, /legendCount\(type\)/);
  assert.match(app, /<atlas-activity[^>]*\(dateSelected\)="showActivityDate\(\$event\)"/);
});
