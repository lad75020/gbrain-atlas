import { forceCollide, forceLink, forceSimulation, forceX, forceY, type SimulationLinkDatum } from 'd3-force';
import type { Graph } from './models';

// Independent samples per page keep its spiral arm stable as batches stream in.
function sample(key: string) {
  let seed = 2166136261;
  for (const ch of key) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
}

export function galaxyLayout({ pages, links }: Graph, compact = true) {
  // The wire format has slug-only endpoints. Never assign an ambiguous edge to a source.
  const ids = new Map<string, number>();
  const neighbors = pages.map(() => new Set<number>());
  pages.forEach((p, i) => ids.set(p.slug, ids.has(p.slug) ? -1 : i));
  const edges: [number, number][] = [];
  for (const { from, to } of links) {
    const a = ids.get(from), b = ids.get(to);
    if (a === undefined || b === undefined || a < 0 || b < 0 || a === b || neighbors[a].has(b)) continue;
    neighbors[a].add(b); neighbors[b].add(a); edges.push([a, b]);
  }
  const peak = neighbors.reduce((n, set) => Math.max(n, set.size), 1);
  const radiusScale = Math.min(1, Math.sqrt(400 / Math.max(1, pages.length)));
  const nodes = pages.map((page, i) => {
    const rand = sample(`${page.sourceId}\0${page.slug}`);
    const degree = neighbors[i].size, heat = Math.log1p(degree) / Math.log1p(peak);
    const r = (.12 + .86 * Math.sqrt(rand())) * (1 - .78 * heat);
    const angle = Math.floor(rand() * 4) * Math.PI / 2 + r * 3.7 + (rand() - .5) * .68;
    return { page, degree, heat, radius: (.009 + .027 * heat) * radiusScale,
      x: r * Math.cos(angle), y: r * Math.sin(angle), z: (rand() - .5) * (degree ? .024 : .13) };
  });
  if (compact && edges.length) compactLinks(nodes, edges);
  return { nodes, edges };
}

type GalaxyNode = ReturnType<typeof galaxyLayout>['nodes'][number];

function compactLinks(nodes: GalaxyNode[], edges: [number, number][]) {
  // Canonical order keeps the layout independent of page and link arrival order.
  const order = nodes.map(({ page }, i) => ({ i, key: `${page.sourceId}\0${page.slug}` }))
    .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const indices = new Map(order.map(({ i }, index) => [i, index]));
  const particles = order.map(({ i }) => ({ x: nodes[i].x, y: nodes[i].y, radius: nodes[i].radius, degree: nodes[i].degree }));
  type Particle = typeof particles[number];
  const springs = edges.map(([a, b]) => {
    const x = indices.get(a)!, y = indices.get(b)!;
    return { source: Math.min(x, y), target: Math.max(x, y) };
  }).sort((a, b) => a.source - b.source || a.target - b.target);
  const spacing = (p: Particle) => p.radius + .004;
  const anchor = (p: Particle) => p.degree ? .006 : .45;
  const link = forceLink<Particle, SimulationLinkDatum<Particle>>(springs)
    .distance(edge => spacing(edge.source as Particle) + spacing(edge.target as Particle))
    .strength(.8);
  const collision = forceCollide<Particle>(spacing);
  const ticks = Math.max(14, Math.min(64, Math.floor(72_000 / particles.length)));
  const simulation = forceSimulation(particles).stop().alphaDecay(1 - Math.pow(.025, 1 / ticks))
    .force('anchorX', forceX<Particle>(p => p.x).strength(anchor))
    .force('anchorY', forceY<Particle>(p => p.y).strength(anchor))
    .force('link', link).force('collision', collision);
  simulation.tick(ticks);
  // Settle spacing after the final spring pass, including around dense hubs.
  simulation.force('link', null).force('anchorX', null).force('anchorY', null).velocityDecay(.65).tick(6);
  order.forEach(({ i }, index) => {
    const { x, y } = particles[index];
    nodes[i].x = x; nodes[i].y = y;
  });
}

export function projectGalaxy(nodes: ReturnType<typeof galaxyLayout>['nodes'], yaw: number, tilt: number, zoom: number, w: number, h: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
  return nodes.map((n, index) => {
    const y = n.x * s + n.y * c, depth = y * st + n.z * ct;
    const k = Math.min(w, h) * .44 * zoom / (1 - depth / 3.4);
    return { index, x: w / 2 + (n.x * c - n.y * s) * k, y: h / 2 + (y * ct - n.z * st) * k, depth, r: Math.max(1, n.radius * k) };
  });
}
