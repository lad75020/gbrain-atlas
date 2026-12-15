import type { GraphNode } from './graph-layout';
import type { Link, Page } from './models';

// Fixed radii keep the overview independent of the total number of pages.
const bands = [
  { min: 20, radius: 55, capacity: 6, label: '20+ links' },
  { min: 5, radius: 110, capacity: 12, label: '5–19 links' },
  { min: 2, radius: 165, capacity: 18, label: '2–4 links' },
  { min: 1, radius: 220, capacity: 24, label: '1 link' },
  { min: 0, radius: 275, capacity: 8, label: '0 links' },
];

export function arrangeHubOverview(pages: Page[], knownLinks: Link[], visibleLinks: Link[], selected: string | null) {
  const neighbors = new Map(pages.map(page => [page.slug, new Set<string>()]));
  for (const { from, to } of knownLinks) {
    if (from === to || !neighbors.has(from) || !neighbors.has(to)) continue;
    neighbors.get(from)!.add(to);
    neighbors.get(to)!.add(from);
  }
  const groups = bands.map(() => [] as { page: Page; degree: number }[]);
  for (const page of pages) {
    const degree = neighbors.get(page.slug)!.size;
    groups[bands.findIndex(band => degree >= band.min)].push({ page, degree });
  }
  const nodes: (GraphNode & { degree: number })[] = [];
  const guides = bands.flatMap((band, i) => {
    const group = groups[i];
    if (!group.length) return [];
    group.sort((a, b) => b.degree - a.degree || a.page.slug.localeCompare(b.page.slug));
    const visible = group.slice(0, band.capacity);
    const selectedEntry = group.find(entry => entry.page.slug === selected);
    if (selectedEntry && !visible.includes(selectedEntry)) visible[visible.length - 1] = selectedEntry;
    visible.forEach(({ page, degree }, j) => {
      const angle = -Math.PI / 2 + 2 * Math.PI * (j + .5) / visible.length;
      nodes.push({ id: page.slug, page, degree,
        x: 500 + band.radius * Math.cos(angle), y: 340 + band.radius * Math.sin(angle),
        diameter: Math.min(34, 8 + 4 * Math.log2(1 + degree)) });
    });
    return [{ label: band.label, radius: band.radius, hidden: group.length - visible.length }];
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edges = visibleLinks.flatMap(link => {
    const from = byId.get(link.from), to = byId.get(link.to);
    return from && to ? [{ from, to, type: link.type }] : [];
  });
  return { nodes, edges, guides, width: 1000, height: 680, viewBox: '0 0 1000 680' };
}
