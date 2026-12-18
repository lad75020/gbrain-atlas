import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { signal } from '@angular/core';
import { Toasts } from './toasts.ts';

test('successes and errors expire independently after five seconds while recovery text persists', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const toasts = new Toasts();
  const recovery = signal('');

  toasts.success('Link verified.');
  t.mock.timers.tick(1000);
  toasts.error('Reload Trash before retrying.', recovery);
  assert.deepEqual(toasts.items().map(({ kind }) => kind), ['success', 'error']);

  t.mock.timers.tick(3999);
  assert.equal(toasts.items().length, 2);
  t.mock.timers.tick(1);
  assert.deepEqual(toasts.items().map(({ kind }) => kind), ['error']);
  t.mock.timers.tick(1000);
  assert.deepEqual(toasts.items(), []);
  assert.equal(recovery(), 'Reload Trash before retrying.');
});

test('notifications for an open modal return to the page on close and retain their original expiry', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dialog = new EventTarget();
  Object.defineProperty(globalThis, 'document', {
    configurable: true, value: { querySelector: () => dialog },
  });
  t.after(() => { delete globalThis.document; });

  const toasts = new Toasts();
  toasts.success('Main model saved and verified.');
  assert.equal(toasts.items()[0].dialog, dialog);
  t.mock.timers.tick(2000);
  dialog.dispatchEvent(new Event('close'));
  assert.equal(toasts.items()[0].dialog, null);
  t.mock.timers.tick(3000);
  assert.deepEqual(toasts.items(), []);
});

const source = name => readFileSync(new URL(name, import.meta.url), 'utf8');

test('Settings is in the sidebar and the search and orphan spinners have accessible status text', () => {
  const app = source('./app.html');
  assert.match(app, /<aside class="sidebar"[\s\S]*?<app-settings[\s\S]*?<\/aside>/);
  assert.doesNotMatch(app, /class="topbar"/);
  assert.match(app, /type="submit" aria-label="Search" title="Search"[\s\S]*?<\/button>\s*@if \(searchLoading\(\)\)[\s\S]*?class="visually-hidden">Searching…/);
  const orphans = source('./orphans.html');
  assert.match(orphans, /@if \(loading\(\)\)\s*\{\s*<span role="status">\s*<span class="spinner" aria-hidden="true"><\/span>\s*<span class="visually-hidden">Loading orphans…<\/span>/);
  assert.doesNotMatch(source('./operations-health.ts'), /Turn off automatic extraction/);
});

test('toast outlets use pre-existing live regions and are mounted in write dialogs', () => {
  const outlet = source('./toast-outlet.ts');
  assert.match(outlet, /role="status"[^>]*>\s*@for \(toast of successes\(\)/);
  assert.match(outlet, /role="alert"[^>]*>\s*@for \(toast of failures\(\)/);
  for (const name of ['./settings.html', './authoring.html']) {
    assert.match(source(name), /<dialog[^>]*>\s*<atlas-toast-outlet \[dialog\]="dialog"/);
  }
});
