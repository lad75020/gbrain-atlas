import test from 'node:test';
import assert from 'node:assert/strict';
import { arrangeGraph } from './graph-layout.ts';

const pages = (...slugs) => slugs.map(slug => ({ slug, title: slug, type: 'concept' }));
const link = (from, to) => ({ from, to, type: 'related_to', source: 'brain' });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const centerDistance = node => Math.hypot(node.x - 500, node.y - 340);
const radiiOf = nodes => [...new Set(nodes.map(node => Number(centerDistance(node).toFixed(8))))].sort((a, b) => a - b);
const clearance = (node, count) => node.diameter / 2 + (count > 250 ? 1 : 7) + 2;

function assertHitAreasSeparated(nodes) {
  for (const [i, a] of nodes.entries()) {
    for (const b of nodes.slice(i + 1)) {
      const minimum = clearance(a, nodes.length) + clearance(b, nodes.length);
      assert.ok(distance(a, b) >= minimum - 1e-8, `${a.id} and ${b.id} overlap`);
    }
  }
}

test('crowded equal-degree pages fill closely spaced rings from their preferred radius', () => {
  const all = pages(...Array.from({ length: 64 }, (_, i) => `tie-${i}`));
  all.forEach((page, i) => { page.type = i % 2 ? 'person' : 'project'; });
  const links = [];
  for (let i = 0; i < all.length; i += 2) links.push(link(all[i].slug, all[i + 1].slug));
  const { nodes, edges, viewBox } = arrangeGraph(all, links, links);
  assert.ok(nodes.every(node => node.diameter === 32));
  assert.deepEqual(radiiOf(nodes), [35, 85, 135, 185, 235]);
  assert.equal(nodes.filter(node => centerDistance(node) < 36).length, 3);
  assert.equal(edges.length, links.length);
  assert.equal(viewBox, '0 0 1000 680');
  assertHitAreasSeparated(nodes);
  assert.deepEqual(arrangeGraph(all, links, links).nodes.map(({ x, y }) => [x, y]), nodes.map(({ x, y }) => [x, y]));
});

test('linked equal-degree nodes are ordered to shorten links without changing their rings', () => {
  const all = pages(...Array.from({ length: 12 }, (_, i) => `linked-${i}`));
  const links = Array.from({ length: 6 }, (_, i) => link(`linked-${2 * i}`, `linked-${2 * i + 1}`));
  const { nodes } = arrangeGraph(all, links, links);
  const byId = Object.fromEntries(nodes.map(node => [node.id, node]));
  const totalLength = links.reduce((total, edge) => total + distance(byId[edge.from], byId[edge.to]), 0);
  assert.ok(totalLength < 650, `expected shorter linked-node placement, got ${totalLength}`);
  assert.deepEqual(radiiOf(nodes), [35, 85]);
  assertHitAreasSeparated(nodes);
  assert.deepEqual(arrangeGraph(all, links, links).nodes.map(({ x, y }) => [x, y]), nodes.map(({ x, y }) => [x, y]));
});

test('link shortening preserves overflow ring geometry and hidden-link degree priority', () => {
  const all = pages(...Array.from({ length: 64 }, (_, i) => `overflow-${i}`));
  const links = Array.from({ length: 32 }, (_, i) => link(`overflow-${2 * i}`, `overflow-${2 * i + 1}`));
  const { nodes, edges } = arrangeGraph(all, links, []);
  assert.equal(edges.length, 0);
  assert.deepEqual(radiiOf(nodes), [35, 85, 135, 185, 235]);
  assertHitAreasSeparated(nodes);
  assert.deepEqual(arrangeGraph(all, links, []).nodes.map(({ x, y }) => [x, y]), nodes.map(({ x, y }) => [x, y]));
});

test('cross-ring links are included when minimizing total link length', () => {
  const all = pages(...Array.from({ length: 8 }, (_, i) => `cross-${i}`));
  const pairs = [[0,4],[0,5],[1,4],[1,6],[2,3],[2,6],[5,6]];
  const links = pairs.map(([a, b]) => link(`cross-${a}`, `cross-${b}`));
  const { nodes } = arrangeGraph(all, links, links);
  const byId = Object.fromEntries(nodes.map(node => [node.id, node]));
  const totalLength = links.reduce((total, edge) => total + distance(byId[edge.from], byId[edge.to]), 0);
  assert.ok(totalLength <= 678.7217193643475 + 1e-8, `expected no regression from 678.72, got ${totalLength}`);
  assert.deepEqual(nodes.map(node => Number(centerDistance(node).toFixed(8))),
    [85.5, 85.5, 85.5, 155, 85.5, 85.5, 25, 185]);
  assert.deepEqual(radiiOf(nodes), [25, 85.5, 155, 185]);
  assertHitAreasSeparated(nodes);
  assert.deepEqual(arrangeGraph(all, links, links).nodes.map(({ x, y }) => [x, y]), nodes.map(({ x, y }) => [x, y]));
});

test('two-node rings can swap when it shortens cross-ring links', () => {
  const all = pages('path-0', 'path-1', 'path-2', 'path-3');
  const links = [link('path-0', 'path-1'), link('path-1', 'path-2'), link('path-2', 'path-3')];
  const { nodes } = arrangeGraph(all, links, links);
  const byId = Object.fromEntries(nodes.map(node => [node.id, node]));
  const totalLength = links.reduce((total, edge) => total + distance(byId[edge.from], byId[edge.to]), 0);
  assert.ok(totalLength <= 319.4811 + 1e-4, `expected two-node swap to shorten links, got ${totalLength}`);
  assert.deepEqual(nodes.map(node => Number(centerDistance(node).toFixed(8))), [155, 25, 25, 155]);
  assertHitAreasSeparated(nodes);
});

test('a large sparse cycle has bounded layout work', () => {
  const all = pages(...Array.from({ length: 2048 }, (_, i) => `large-${i}`));
  const links = all.map((page, i) => link(page.slug, all[(i + 1) % all.length].slug));
  const start = performance.now();
  const { nodes } = arrangeGraph(all, links, links);
  const elapsed = performance.now() - start;
  assert.equal(nodes.length, all.length);
  assert.ok(elapsed < 5000, `expected bounded layout work, got ${elapsed.toFixed(1)}ms`);
  assert.ok(nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y)));
});

test('sparse isolated pages start at the minimum or just outside the connected extent', () => {
  const onlyIsolated = arrangeGraph(pages('one', 'two'), [], []);
  assert.deepEqual(radiiOf(onlyIsolated.nodes), [100]);
  assert.equal(onlyIsolated.viewBox, '0 0 1000 680');

  const all = pages('hub', 'a', 'b', 'c', 'alone');
  const links = [link('hub', 'a'), link('hub', 'b'), link('hub', 'c')];
  const { nodes, viewBox } = arrangeGraph(all, links, links);
  const alone = nodes.find(node => node.id === 'alone');
  const connectedExtent = Math.max(...nodes.filter(node => node !== alone)
    .map(node => centerDistance(node) + clearance(node, nodes.length)));
  assert.ok(Math.abs(centerDistance(alone) - (connectedExtent + clearance(alone, nodes.length))) < 1e-8);
  assert.equal(viewBox, '0 0 1000 680');
  assertHitAreasSeparated(nodes);
});

test('crowded isolated pages fill consecutive rings outward at hit-area spacing', () => {
  const all = pages(...Array.from({ length: 100 }, (_, i) => `isolated-${i}`));
  const { nodes, viewBox } = arrangeGraph(all, [], []);
  assert.deepEqual(radiiOf(nodes), [100, 126, 152, 178]);
  assert.equal(nodes.filter(node => centerDistance(node) < 101).length, 24);
  assert.equal(viewBox, '0 0 1000 680');
  assertHitAreasSeparated(nodes);
});

test('overflow preserves degree priority and clearance across adjacent rings and groups', () => {
  const cycle = pages(...Array.from({ length: 18 }, (_, i) => `cycle-${i}`));
  const all = [...cycle, ...pages('a', 'b', 'alone')];
  const links = [...cycle.map((page, i) => link(page.slug, cycle[(i + 1) % cycle.length].slug)), link('a', 'b')];
  const { nodes } = arrangeGraph(all, links, []);
  const high = nodes.slice(0, cycle.length);
  const low = nodes.slice(cycle.length, -1);
  assert.deepEqual(radiiOf(high), [25, 75, 125]);
  assert.deepEqual(radiiOf(low), [169]);
  assert.deepEqual(radiiOf(nodes.slice(-1)), [201]);
  assertHitAreasSeparated(nodes);
});

test('uncrowded degree groups keep a single ring at the preferred radius', () => {
  const links = [link('a', 'b')];
  const { nodes } = arrangeGraph(pages('a', 'b'), links, links);
  assert.deepEqual(radiiOf(nodes), [35]);
  assertHitAreasSeparated(nodes);
});

test('degree determines icon diameter and radial priority, including hidden links', () => {
  const all = pages('hub', 'a', 'b', 'c', 'leaf', 'alone');
  const links = [link('hub', 'a'), link('hub', 'b'), link('hub', 'c'), link('a', 'leaf')];
  const { nodes, edges } = arrangeGraph(all, links, []);
  const byId = Object.fromEntries(nodes.map(node => [node.id, node]));
  assert.equal(edges.length, 0);
  assert.equal(byId.hub.diameter, 32);
  assert.equal(byId.alone.diameter, 8);
  assert.ok(byId.a.diameter > byId.b.diameter);
  assert.ok(centerDistance(byId.hub) < centerDistance(byId.a));
  assert.ok(centerDistance(byId.a) < centerDistance(byId.b));
  assert.ok(centerDistance(byId.b) < centerDistance(byId.alone));
});

test('outward ordering puts all higher-degree rings farther out without changing dot sizes', () => {
  const cycle = pages(...Array.from({ length: 32 }, (_, i) => `cycle-${i}`));
  const all = [...cycle, ...pages('a', 'b', 'alone')];
  const links = [...cycle.map((page, i) => link(page.slug, cycle[(i + 1) % cycle.length].slug)), link('a', 'b')];
  const normal = arrangeGraph(all, links, []);
  const inverted = arrangeGraph(all, links, [], true);
  const high = inverted.nodes.slice(0, cycle.length);
  const low = inverted.nodes.slice(cycle.length, -1);
  const [alone] = inverted.nodes.slice(-1);
  assert.ok(high.every(node => low.every(other => centerDistance(node) > centerDistance(other))));
  assert.ok(low.every(node => centerDistance(node) > centerDistance(alone)));
  assert.deepEqual(inverted.nodes.map(node => node.diameter), normal.nodes.map(node => node.diameter));
  assert.equal(inverted.edges.length, 0);
  assertHitAreasSeparated(inverted.nodes);
});

test('visible edges connect the positioned nodes inside the isolated ring', () => {
  const all = pages('hub', 'a', 'b', 'c', 'unlinked');
  const links = [link('hub', 'a'), link('hub', 'b'), link('hub', 'c')];
  const { nodes, edges } = arrangeGraph(all, links, links);
  const byId = Object.fromEntries(nodes.map(node => [node.id, node]));
  assert.deepEqual(edges, links.map(({ from, to, type }) => ({ from: byId[from], to: byId[to], type })));
  assert.ok(nodes.slice(0, -1).every(node => centerDistance(node) < centerDistance(byId.unlinked)));
});

test('thousands of unlinked nodes occupy circular peripheral rings within the expanded chart', () => {
  const { nodes, width, height } = arrangeGraph(pages(...Array.from({ length: 2958 }, (_, i) => `page-${i}`)), [], []);
  const radii = nodes.map(centerDistance);
  assert.equal(nodes.length, 2958);
  assert.ok(Math.min(...radii) > 90);
  assert.ok(nodes.every(node => node.diameter === 8));
  assert.ok(nodes.every(node => Math.abs(node.x - 500) + 8 < width / 2 && Math.abs(node.y - 340) + 8 < height / 2));
});

test('a full-size preview never spills isolated nodes through the center or outside the rings', () => {
  const all = pages(...Array.from({ length: 4298 }, (_, i) => `page-${i}`));
  const { nodes, height } = arrangeGraph(all, [], []);
  assert.equal(nodes.length, all.length);
  assert.ok(nodes.every(node => centerDistance(node) >= 100 - 1e-8 && centerDistance(node) + 8 < height / 2));
});

test('a sparse outer ring expands the viewBox only for occupied bounds', () => {
  const all = pages(...Array.from({ length: 1609 }, (_, i) => `isolated-${i}`));
  const { nodes, width, height } = arrangeGraph(all, [], []);
  const extra = Math.max(0, ...nodes.map(node => Math.ceil(
    Math.max(Math.abs(node.x - 500) - 500, Math.abs(node.y - 340) - 340) + clearance(node, nodes.length) + 20
  )));
  assert.ok(extra > 0 && extra < 25);
  assert.equal(width, 1000 + 2 * extra);
  assert.equal(height, 680 + 2 * extra);
});
