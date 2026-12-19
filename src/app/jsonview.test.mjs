import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const exports = {};
const source = readFileSync(new URL('./jsonview.ts', import.meta.url), 'utf8');
runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports });
const { createJsonNode } = exports;

test('JSON tree preserves nesting, types, empty containers and array indexes', () => {
  const root = createJsonNode({ nested: [null, false, 0, '', [], {}] });
  const [nested] = root.children();
  assert.equal(root.summary, '{1 keys}');
  assert.equal(nested.label, '"nested"');
  assert.equal(nested.summary, '[6 items]');
  assert.equal(nested.children(), nested.children());
  assert.deepEqual(Array.from(nested.children(), n => [n.label, n.type, n.summary, n.expandable]), [
    ['0', 'null', 'null', false], ['1', 'boolean', 'false', false], ['2', 'number', '0', false],
    ['3', 'string', '""', false], ['4', 'array', '[]', false], ['5', 'object', '{}', false],
  ]);
});

test('JSON nodes preserve literal text and use only own keys', () => {
  const value = Object.assign(Object.create({ inherited: true }), { '<em>key</em>': '<b>literal</b>', '': 'empty key' });
  assert.deepEqual(Array.from(createJsonNode(value).children(), n => [n.label, n.summary]), [
    ['"<em>key</em>"', '"<b>literal</b>"'], ['""', '"empty key"'],
  ]);
  assert.equal(createJsonNode('null').summary, '"null"');
});
