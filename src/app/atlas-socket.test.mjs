import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as rxjs from 'rxjs';
import ts from 'typescript';

const source = readFileSync(new URL('./atlas-socket.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
});

function streamFixture(t, op = 'graph.stream') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const exports = {};
  runInNewContext(outputText, { exports, setTimeout, clearTimeout, require: name => ({
    '@angular/core': { Injectable: () => value => value }, rxjs,
  })[name] });
  const socket = new exports.AtlasSocket();
  const frames = new rxjs.Subject();
  let cancelled = 0;
  socket.request = () => new rxjs.Observable(subscriber => {
    const subscription = frames.subscribe(subscriber);
    return () => { cancelled++; subscription.unsubscribe(); };
  });
  const state = { events: [], complete: false };
  const subscription = socket.stream(op, {}).subscribe({
    next: frame => state.events.push(frame.event),
    error: error => { state.status = error.status; },
    complete: () => { state.complete = true; },
  });
  t.after(() => subscription.unsubscribe());
  return {
    tick: ms => t.mock.timers.tick(ms), state, cancelled: () => cancelled, subscription,
    emit: (event, data) => frames.next({ type: 'event', event, data }),
    finish: () => frames.complete(),
  };
}

for (const op of ['graph.stream', 'graph.links']) {
  test(`${op} gives each nonempty data batch a fresh 30 seconds`, t => {
    const f = streamFixture(t, op);
    f.tick(29_999);
    if (op === 'graph.stream') f.emit('pages', { pages: [{ slug: 'first' }] });
    else f.emit('batch', { links: [{ from: 'first', to: 'second' }] });
    f.tick(29_999);
    assert.equal(f.state.status, undefined);
    f.emit('batch', { links: [{ from: 'second', to: 'third' }] });
    f.tick(29_999);
    assert.equal(f.state.status, undefined);
    f.tick(1);
    assert.equal(f.state.status, 408);
    assert.equal(f.cancelled(), 1);
  });
}

test('empty batches and phase markers do not postpone a graph stall', t => {
  const f = streamFixture(t);
  f.tick(15_000);
  f.emit('pages', { pages: [] });
  f.emit('pages-done', {});
  f.tick(14_999);
  f.emit('batch', { links: [], linkErrors: 1 });
  assert.equal(f.state.status, undefined);
  f.tick(1);
  assert.equal(f.state.status, 408);
  assert.equal(f.cancelled(), 1);
});

test('graph completion clears the inactivity timer', t => {
  const f = streamFixture(t);
  f.tick(29_999);
  f.emit('done', null);
  f.finish();
  f.tick(60_000);
  assert.deepEqual(f.state, { events: ['done'], complete: true });
  assert.equal(f.cancelled(), 1);
});

test('unsubscribing cancels the graph request without a late timeout', t => {
  const f = streamFixture(t);
  f.subscription.unsubscribe();
  f.tick(30_000);
  assert.equal(f.state.status, undefined);
  assert.equal(f.cancelled(), 1);
});
