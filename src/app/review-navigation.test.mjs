import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ChangeDetectionStrategy, computed, signal, ViewEncapsulation } from '@angular/core';
import * as rxjs from 'rxjs';
import ts from 'typescript';

const transpile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
}).outputText;

function mountAuthoring(options = {}) {
  class Toasts {}
  class AuthoringApi {}
  class DestroyRef {}
  const modules = {
    '@angular/core': {
      ChangeDetectionStrategy, computed, signal, ViewEncapsulation,
      Component: () => component => component,
      DestroyRef,
      inject: token => new Map([
        [Toasts, { success() {}, error() {} }], [AuthoringApi, options.api ?? {}], [DestroyRef, { onDestroy() {} }],
      ]).get(token),
      output: () => ({ emit() {} }),
      viewChild: Object.assign(() => () => null, { required: () => () => null }),
    },
    '@angular/common': {}, '@angular/forms': {}, rxjs,
    '@angular/core/rxjs-interop': { takeUntilDestroyed: () => source => source },
    './toast-outlet': {}, './toasts': { Toasts }, './authoring-api': { AuthoringApi }, './models': {},
  };
  const exports = {};
  runInNewContext(transpile('./authoring.ts'), {
    exports, require: name => modules[name] ?? {},
    location: new URL(options.origin ?? 'http://localhost'),
    window: { confirm: options.confirm ?? (() => false) }, fetch: options.fetch ?? (async () => { throw new Error('offline'); }),
    AbortController, AbortSignal, setTimeout, clearTimeout, TextDecoder, TextEncoder, crypto,
  });
  const authoring = new exports.Authoring();
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  authoring.dialog = () => ({ nativeElement: dialog });
  return { authoring, dialog };
}

test('Review only allows check submissions from localhost or the exact Atlas HTTPS origin', async () => {
  for (const [origin, allowed] of [
    ['http://127.0.0.1:4318', true],
    ['https://mac-studio.tail4d2ab4.ts.net:4318', true],
    ['http://mac-studio.tail4d2ab4.ts.net:4318', false],
    ['https://other.tail4d2ab4.ts.net:4318', false],
  ]) {
    let submissions = 0;
    const { authoring } = mountAuthoring({ origin, confirm: () => true, fetch: async (_url, init) => {
      assert.equal(init.method, 'POST');
      assert.equal(init.body, '{"confirmed":true}');
      submissions++;
      return { ok: true };
    } });
    assert.equal(authoring.canRequestCheck, allowed);
    authoring.contradictionCheck.set({ state: 'idle', available: true, limit: 3, budgetUsd: 0.25, timeoutSeconds: 90 });
    await authoring.runContradictionCheck();
    assert.equal(submissions, Number(allowed));
  }
});

test('main Review tab activates review without opening Page Edition', () => {
  const { authoring, dialog } = mountAuthoring();
  let statusReads = 0;
  authoring.readCheckStatus = async () => { statusReads++; };
  authoring.openReview();
  assert.equal(authoring.mode(), 'review');
  assert.equal(dialog.open, false);
  assert.equal(statusReads, 1);
});

test('opening Page Edition after Review restores an editing mode', () => {
  const { authoring, dialog } = mountAuthoring();
  authoring.openReview();
  authoring.open();
  assert.equal(authoring.mode(), 'capture');
  assert.equal(dialog.open, true);
});

const windowOf = (axes, previous, next) => ({ state: axes.length ? 'ready' : 'empty', value: {
  kind: 'contradictions', findings: axes.map(axis => ({ axis })), batch: { previous, next },
} });

test('finding arrows move one at a time across batch pages, retaining a result on error', () => {
  const calls = [];
  let fail = true;
  const { authoring } = mountAuthoring({ api: { evidence(query) {
    calls.push(query.cursor);
    if (query.cursor === 'second' && fail) return rxjs.throwError(() => new Error('test'));
    return rxjs.of(query.cursor === 'second' ? windowOf(['C', 'D'], 'first', null) : windowOf(['A', 'B'], null, 'second'));
  } } });
  authoring.evidenceMode.set('contradictions');
  authoring.readEvidence();
  assert.equal(authoring.currentFinding().axis, 'A');
  assert.equal(authoring.canBrowseFindings(-1), false);
  authoring.browseFindings(1);
  assert.equal(authoring.currentFinding().axis, 'B');
  assert.deepEqual(calls, [undefined]);
  authoring.browseFindings(1);
  assert.equal(authoring.currentFinding().axis, 'B');
  assert.match(authoring.findingPageError(), /Could not load/);
  fail = false;
  authoring.browseFindings(1);
  assert.equal(authoring.currentFinding().axis, 'C');
  authoring.browseFindings(1);
  assert.equal(authoring.currentFinding().axis, 'D');
  assert.equal(authoring.canBrowseFindings(1), false);
  authoring.browseFindings(-1);
  authoring.browseFindings(-1);
  assert.equal(authoring.currentFinding().axis, 'B');
  assert.deepEqual(calls, [undefined, 'second', 'second', 'first']);
  authoring.resetEvidence();
  assert.equal(authoring.findingIndex(), 0);
});

test('either finding page opens Replace at its exact source and returns to the same finding', () => {
  const requests = [];
  const { authoring, dialog } = mountAuthoring({ api: { submit(action, body) {
    requests.push([action, body.mode, body.sourceId, body.slug]);
    return rxjs.of({ state: 'ready', value: { content: 'Fixture markdown' } });
  } } });
  authoring.readCheckStatus = async () => {};
  authoring.openReview();
  authoring.evidence.set(windowOf(['A', 'B'], null, null));
  authoring.browseFindings(1);
  for (const sourceId of ['brain', 'reference']) {
    authoring.openFindingPage({ sourceId, slug: 'fixture/same-slug' });
    assert.equal(dialog.open, true);
    assert.equal(authoring.mode(), 'replace');
    assert.equal(authoring.content(), 'Fixture markdown');
    dialog.close();
    authoring.closeEditor();
    assert.equal(authoring.mode(), 'review');
    assert.equal(authoring.currentFinding().axis, 'B');
  }
  authoring.receipt.set({ requestId: 'pending' });
  authoring.openFindingPage({ sourceId: 'blocked', slug: 'fixture/same-slug' });
  assert.equal(dialog.open, false);
  assert.deepEqual(requests, [
    ['baseline', 'replace', 'brain', 'fixture/same-slug'],
    ['baseline', 'replace', 'reference', 'fixture/same-slug'],
  ]);
});

test('Newly learned resets to the first result and clears Undo confirmation when navigating', () => {
  const { authoring } = mountAuthoring({ api: { learned: () => rxjs.of({ value: { items: [{ id: '1' }, { id: '2' }] } }) } });
  authoring.refreshLearned();
  authoring.browseLearned(-1);
  assert.equal(authoring.learnedIndex(), 0);
  authoring.confirming.set('1');
  authoring.browseLearned(1);
  authoring.browseLearned(1);
  assert.equal(authoring.learnedIndex(), 1);
  assert.equal(authoring.confirming(), undefined);
  authoring.refreshLearned();
  assert.equal(authoring.learnedIndex(), 0);
});

test('each extraction queue browses one row across offsets or cursors and back without refetching', () => {
  for (const list of ['pending', 'unattributed', 'possible_duplicates']) {
    const calls = [];
    const rows = Array.from({ length: list === 'pending' ? 25 : 2 }, (_, index) => index);
    const next = list === 'possible_duplicates' ? { next_cursor: 'next' } : { next_offset: 25 };
    const { authoring } = mountAuthoring({ api: { extraction(key, offset, cursor) {
      calls.push([key, offset, cursor]);
      const later = offset || cursor;
      const items = later ? [99] : rows;
      return rxjs.of({ value: { [key]: key === 'pending' ? items : { rows: items, ...(later ? {} : next) } } });
    } } });
    const current = () => authoring.extractionRows()[authoring.extractionIndex()];
    authoring.readExtraction(list);
    assert.equal(current(), 0);
    for (let index = 1; index < rows.length; index++) {
      authoring.browseExtraction(1);
      assert.equal(current(), index);
    }
    authoring.browseExtraction(1);
    assert.equal(current(), 99);
    assert.equal(authoring.canBrowseExtraction(1), false);
    authoring.browseExtraction(-1);
    assert.equal(current(), rows.at(-1));
    authoring.browseExtraction(1);
    assert.equal(current(), 99);
    assert.deepEqual(calls, [[list, 0, undefined], list === 'possible_duplicates' ? [list, 0, 'next'] : [list, 25, undefined]]);
  }
});

test('leaving Review stops evidence and contradiction-status work', () => {
  const { authoring } = mountAuthoring();
  authoring.openReview();
  let closed = 0;
  authoring.closeReview = () => { closed++; };
  authoring.leaveReview();
  assert.equal(closed, 1);
});

test('leaving Review during contradiction submission prevents status polling from restarting', async () => {
  let releaseFetch;
  const response = new Promise(resolve => { releaseFetch = () => resolve({ ok: true }); });
  const { authoring } = mountAuthoring({ confirm: () => true, fetch: () => response });
  let statusReads = 0;
  authoring.readCheckStatus = async () => { statusReads++; };
  authoring.contradictionCheck.set({ state: 'idle', available: true, limit: 5, budgetUsd: 1, timeoutSeconds: 10 });
  authoring.openReview();
  const submitting = authoring.runContradictionCheck();
  authoring.leaveReview();
  releaseFetch();
  await submitting;
  assert.equal(statusReads, 1);
});

test('legacy Review entry points share the central visibility lifecycle', () => {
  const { authoring, dialog } = mountAuthoring();
  let statusReads = 0;
  authoring.readCheckStatus = async () => { statusReads++; };
  authoring.open('review');
  assert.equal(authoring.mode(), 'review');
  assert.equal(authoring.reviewVisible, true);
  assert.equal(dialog.open, true);
  authoring.leaveReview();
  authoring.busy.set(true);
  authoring.selectTab('review');
  assert.equal(authoring.reviewVisible, false);
  authoring.busy.set(false);
  authoring.selectTab('review');
  assert.equal(authoring.reviewVisible, true);
  assert.equal(statusReads, 2);
});

test('light theme variables cover both authoring surfaces', () => {
  const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(styles, /\.shell\[data-theme=light\] :is\(app-settings, app-authoring, \.authoring-surface, app-page-recovery dialog\)/);
  assert.match(styles, /\.shell\[data-theme=light\] :is\(app-authoring, \.authoring-surface\)\s*\{/);
});

test('disabled authoring labels retain readable contrast', () => {
  const styles = readFileSync(new URL('./authoring.css', import.meta.url), 'utf8');
  assert.match(styles, /\.authoring-surface :is\(button, input, select, textarea\):disabled\s*\{[^}]*opacity:\s*\.75/s);
  assert.match(styles, /\.authoring-surface button\.primary:disabled\s*\{[^}]*opacity:\s*1/s);
});

test('primary button text contrasts with the liquid-glass background', () => {
  const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(styles, /--authoring-on-accent:\s*var\(--accent-ink,\s*#142720\)/);
});

test('Page Edition contains only editing actions and exposes a central review template', () => {
  const { authoring } = mountAuthoring();
  assert.deepEqual(Array.from(authoring.tabs, tab => tab.mode), ['capture', 'create', 'replace', 'append', 'batch']);
  const template = readFileSync(new URL('./authoring.html', import.meta.url), 'utf8');
  assert.match(template, /<h2 id="authoring-heading">Page Edition<\/h2>/);
  assert.doesNotMatch(template, /GBrain authoring and review/);
  assert.match(template, /<ng-template #reviewPanel>/);
  const appTemplate = readFileSync(new URL('./app.html', import.meta.url), 'utf8');
  assert.match(appTemplate, /@case \('review'\)[\s\S]*?authoring\.reviewPanel\(\)/);
  const styles = readFileSync(new URL('./authoring.css', import.meta.url), 'utf8');
  assert.match(styles, /\.authoring-surface\s*\{[^}]*--surface:/s);
  assert.match(styles, /\.authoring-surface\s*\{[^}]*--panel:/s);
  assert.match(styles, /\.authoring-surface\s*\{[^}]*--control:/s);
  assert.match(styles, /\.authoring-surface :is\(fieldset, section\)/);
});
