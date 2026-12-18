import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseTemplate, TmplAstRecursiveVisitor } from '@angular/compiler';

const readSource = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const attr = (element, name) => element.attributes.find((attribute) => attribute.name === name)?.value;
const binding = (element, name) => element.inputs.find((input) => input.name === name)?.value.source;

function elementsIn(file) {
  const template = parseTemplate(readSource(file), file);
  assert.equal(template.errors, null);
  const elements = [];
  class Collector extends TmplAstRecursiveVisitor {
    visitElement(element) {
      elements.push(element);
      super.visitElement(element);
    }
  }
  const collector = new Collector();
  for (const node of template.nodes) node.visit(collector);
  return elements;
}

test('the inspector announces connection loading while showing only a spinner', () => {
  const status = elementsIn('app.html').find((element) =>
    attr(element, 'role') === 'status' &&
    element.children.some((child) => child.children?.some((text) => text.value?.startsWith('Reading connections…')))
  );
  assert.ok(status);
  assert.deepEqual(status.children.map((child) => attr(child, 'class')), ['spinner', 'visually-hidden']);
  assert.equal(attr(status.children[0], 'aria-hidden'), 'true');
});

test('Settings uses the same icon button and SVG sizing as the other sidebar actions', () => {
  for (const [file, label] of [['settings.html', 'Settings'], ['app.html', 'Write to GBrain']]) {
    const button = elementsIn(file).find((element) => attr(element, 'aria-label') === label);
    assert.ok(button);
    assert.ok(attr(button, 'class').split(' ').includes('atlas-icon-button'));
    assert.equal(attr(button, 'aria-haspopup'), 'dialog');
    assert.equal(button.children[0].name, ':svg:svg');
    assert.equal(attr(button.children[0], 'aria-hidden'), 'true');
  }
});

test('Orphans icon actions keep their accessible names, tooltips, and existing behavior', () => {
  const buttons = elementsIn('orphans.html').filter((element) => element.name === 'button');
  for (const [label, handler, disabledBinding, disabled] of [
    ['Refresh', 'refresh()', 'aria-disabled', 'loading() || adding() || !!pending()'],
    ['Check link', 'addLink(true)', 'disabled', 'adding()'],
    ['Choose link target', 'editor() === page ? closeEditor() : openEditor(page)', 'disabled', 'linkDisabled()'],
    ['Add link', 'addLink()', 'aria-disabled', '!selected() || !linkType() || editorLocked()'],
  ]) {
    const button = buttons.find((element) => attr(element, 'title') === label);
    assert.ok(button, label);
    assert.ok(attr(button, 'class').split(' ').includes('atlas-icon-button'));
    assert.equal(button.outputs.find((output) => output.name === 'click')?.handler.source, handler);
    assert.equal(binding(button, disabledBinding), disabled);
    if (disabledBinding === 'aria-disabled') {
      assert.equal(binding(button, 'disabled'), undefined);
      assert.equal(attr(button, 'disabled'), undefined);
    }
    if (label === 'Choose link target') {
      assert.equal(binding(button, 'aria-label'), "'Choose link target for ' + page.slug");
      assert.equal(binding(button, 'aria-expanded'), 'editor() === page');
    } else {
      assert.equal(attr(button, 'aria-label'), label);
    }
  }
});

test('Orphans has a labelled native switch that stays enabled during reads', () => {
  const label = elementsIn('orphans.html').find(element => element.name === 'label' &&
    element.children.some(child => child.value?.includes('Include excluded pages')));
  const control = label?.children.find(element => element.name === 'input');
  assert.ok(control);
  assert.equal(attr(control, 'type'), 'checkbox');
  assert.equal(attr(control, 'role'), 'switch');
  assert.equal(attr(control, 'aria-describedby'), undefined);
  assert.equal(binding(control, 'checked'), 'includeExcluded()');
  assert.equal(binding(control, 'disabled'), 'adding() || !!pending()');
  assert.equal(control.outputs.find(output => output.name === 'change')?.handler.source,
    'setIncludeExcluded($any($event.target).checked)');
});

test('the ranked view keeps its tab ID and is labeled Hubs', () => {
  assert.match(readSource('app.ts'), /\{ id: 'ranked', label: 'Hubs' \}/);
});

test('version history announces its loading state and uses the reduced-motion spinner', () => {
  const status = elementsIn('page-recovery.html').find(element => attr(element, 'role') === 'status' &&
    element.children.some(child => child.children?.some(text => text.value === 'Loading version history…')));
  assert.ok(status);
  assert.deepEqual(status.children.map(child => attr(child, 'class')), ['spinner', 'visually-hidden']);
  assert.equal(attr(status.children[0], 'aria-hidden'), 'true');
  assert.match(readSource('../styles.css'), /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.spinner\s*\{\s*animation:\s*none/);
});

test('orphan picker puts labelled controls in the same wrapping row and locks both during writes', () => {
  const elements = elementsIn('orphans.html');
  const fields = elements.find(element => attr(element, 'class') === 'orphan-picker-fields');
  assert.ok(fields);
  const [search, select] = fields.children.filter(child => child.name === 'div');
  assert.equal(attr(search.children.find(child => child.name === 'label'), 'for'), 'orphan-search');
  assert.equal(attr(select.children.find(child => child.name === 'label'), 'for'), 'orphan-link-type');
  for (const control of [search.children.find(child => child.name === 'input'), select.children.find(child => child.name === 'select')]) {
    assert.equal(binding(control, 'disabled'), 'editorLocked()');
  }
  const styles = readSource('orphans.css');
  assert.match(styles, /\.orphan-picker-fields\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;/);
  assert.match(styles, /\.orphan-picker-field\s*\{[^}]*flex:\s*1 1 9rem;[^}]*min-width:\s*0;/);
  assert.match(styles, /\.orphan-search-field\s*\{[^}]*flex:\s*2 1 13rem;/);
});
