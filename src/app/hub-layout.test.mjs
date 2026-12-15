import test from 'node:test';
import assert from 'node:assert/strict';
import { arrangeHubOverview } from './hub-layout.ts';

const page = slug => ({ slug, title: slug, type: 'project' });
const link = (from, to) => ({ from, to, type: 'mentions' });

test('hub overview uses distinct in-view neighbors, fixed bands and bounded node sizes', () => {
  const pages = [page('hub'), ...Array.from({ length: 60 }, (_, i) => page(`leaf-${i}`)), page('isolated')];
  const links = [...pages.slice(1, 61).map(p => link('hub', p.slug)), link('leaf-0', 'hub'), link('hub', 'outside'), link('hub', 'hub')];
  const result = arrangeHubOverview(pages, links, links, 'leaf-59');
  const hub = result.nodes.find(n => n.id === 'hub');
  const leaf = result.nodes.find(n => n.id === 'leaf-59');
  assert.equal(hub.degree, 60);
  assert.equal(leaf.degree, 1);
  assert.ok(hub.diameter > leaf.diameter && hub.diameter <= 34);
  assert.ok(Math.hypot(hub.x - 500, hub.y - 340) < Math.hypot(leaf.x - 500, leaf.y - 340));
  assert.deepEqual(result.guides.map(b => [b.label, b.hidden]), [['20+ links', 0], ['1 link', 36], ['0 links', 0]]);
  assert.equal(result.nodes.length, 26);
  assert.ok(result.edges.some(e => e.to.id === 'leaf-59'));
  assert.ok(result.edges.every(e => result.nodes.includes(e.from) && result.nodes.includes(e.to)));
  assert.equal(result.viewBox, '0 0 1000 680');
});
