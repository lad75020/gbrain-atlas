import type { Graph } from './models';

// Independent samples per page keep its spiral arm stable as batches stream in.
function sample(key: string) {
  let seed = 2166136261;
  for (const ch of key) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
}

export function galaxyLayout({ pages, links }: Graph) {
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
  const nodes = pages.map((page, i) => {
    const rand = sample(`${page.sourceId}\0${page.slug}`);
    const degree = neighbors[i].size, heat = Math.log1p(degree) / Math.log1p(peak);
    const r = (.12 + .86 * Math.sqrt(rand())) * (1 - .78 * heat);
    const angle = Math.floor(rand() * 4) * Math.PI / 2 + r * 3.7 + (rand() - .5) * .68;
    return { page, degree, heat, radius: .009 + .027 * heat, x: r * Math.cos(angle), y: r * Math.sin(angle), z: (rand() - .5) * (.13 + .15 * heat) };
  });
  return { nodes, edges };
}

export function projectGalaxy(nodes: ReturnType<typeof galaxyLayout>['nodes'], yaw: number, tilt: number, zoom: number, w: number, h: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
  return nodes.map((n, index) => {
    const y = n.x * s + n.y * c, depth = y * st + n.z * ct;
    const k = Math.min(w, h) * .44 * zoom / (1 - depth / 3.4);
    return { index, x: w / 2 + (n.x * c - n.y * s) * k, y: h / 2 + (y * ct - n.z * st) * k, depth, r: Math.max(1, n.radius * k) };
  });
}
