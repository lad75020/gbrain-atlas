import test from 'node:test';
import assert from 'node:assert/strict';
import { arrangeGraph } from './graph-layout.ts';

const pages = (...slugs) => slugs.map(slug => ({ slug, title: slug, type: 'concept' }));
const link = (from, to) => ({ from, to, type: 'related_to', source: 'brain' });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const centerDistance = node => Math.hypot(node.x - 500, node.y - 340);

test('a crowded ring expands while mixed page types of equal degree stay equally distant and clickable', () => {
  const all = pages(...Array.from({ length: 64 }, (_, i) => `tie-${i}`));
  all.forEach((page, i) => { page.type = i % 2 ? 'person' : 'project'; });
  const links = all.filter((_, i) => i % 2 === 0).map((page, i) => link(page.slug, all[i * 2 + 1].slug));
  const { nodes, width, height } = arrangeGraph(all, links, links);
  const radius = centerDistance(nodes[0]);
  assert.ok(radius > 35);
  assert.ok(width > 1000 && height > 680);
  for (const [i, a] of nodes.entries()) {
    assert.ok(Math.abs(centerDistance(a) - radius) < 1e-8);
    for (const b of nodes.slice(i + 1)) assert.ok(distance(a, b) > (a.diameter + b.diameter) / 2 + 14);
  }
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

test('linked nodes stay closer together than unlinked peripheral nodes', () => {
  const all = pages('hub', 'a', 'b', 'c', 'unlinked');
  const links = [link('hub', 'a'), link('hub', 'b'), link('hub', 'c')];
  const byId = Object.fromEntries(arrangeGraph(all, links, links).nodes.map(node => [node.id, node]));
  assert.ok(distance(byId.hub, byId.a) < distance(byId.hub, byId.unlinked));
  assert.ok(distance(byId.hub, byId.b) < distance(byId.hub, byId.unlinked));
  assert.ok(distance(byId.hub, byId.c) < distance(byId.hub, byId.unlinked));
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
