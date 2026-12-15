import { forceCollide, forceLink, forceManyBody, forceRadial, forceSimulation, type SimulationNodeDatum } from 'd3-force';
import type { Link, Page } from './models';

export interface GraphNode extends SimulationNodeDatum {
  id: string;
  page: Page;
  x: number;
  y: number;
  diameter: number;
  degree?: number;
}
export interface GraphEdge { from: GraphNode; to: GraphNode; type: string }

const CX = 500;
const CY = 340;
const OUTER_RADIUS = 290;
const MIN_RING_RADIUS = 100;
const strokeAllowance = 2;

export function arrangeGraph(pages: Page[], knownLinks: Link[], visibleLinks: Link[]) {
  const nodes: GraphNode[] = pages.map(page => ({ id: page.slug, page, x: CX, y: CY, diameter: 8 }));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const degree = new Map(nodes.map(node => [node.id, 0]));
  const validLinks = knownLinks.filter(link => byId.has(link.from) && byId.has(link.to) && link.from !== link.to);
  for (const link of validLinks) {
    degree.set(link.from, degree.get(link.from)! + 1);
    degree.set(link.to, degree.get(link.to)! + 1);
  }
  const maxDegree = Math.max(0, ...degree.values());
  const connected = nodes.filter(node => degree.get(node.id)! > 0);
  const isolated = nodes.filter(node => degree.get(node.id) === 0);
  for (const node of connected) node.diameter = 8 + 24 * degree.get(node.id)! / maxDegree;

  const halo = pages.length > 250 ? 1 : 7;
  const clearance = (node: GraphNode) => node.diameter / 2 + halo + strokeAllowance;
  let extent = 0;
  if (connected.length) {
    const innerLimit = 155;
    const targetRadius = (node: GraphNode) => maxDegree === 1 ? 35 : 16 + (maxDegree - degree.get(node.id)!) / (maxDegree - 1) * (innerLimit - 16);
    connected.forEach((node, i) => {
      const angle = i * 2.399963229728653;
      node.x = CX + Math.cos(angle) * targetRadius(node);
      node.y = CY + Math.sin(angle) * targetRadius(node);
    });
    const edges = validLinks.map(link => ({ source: link.from, target: link.to }));
    const simulation = forceSimulation(connected)
      .force('links', forceLink<GraphNode, typeof edges[number]>(edges).id(node => node.id).distance(48).strength(.6))
      .force('charge', forceManyBody().strength(-85))
      .force('radial', forceRadial<GraphNode>(targetRadius, CX, CY).strength(.75))
      .force('collision', forceCollide<GraphNode>(node => node.diameter / 2 + 4))
      .stop();
    for (let i = 0; i < 160; i++) simulation.tick();
    simulation.stop();
    const rings = new Map<number, GraphNode[]>();
    for (const node of connected) {
      const count = degree.get(node.id)!;
      const group = rings.get(count);
      if (group) group.push(node);
      else rings.set(count, [node]);
    }
    for (const count of [...rings.keys()].sort((a, b) => b - a)) {
      const group = rings.get(count)!;
      const padding = clearance(group[0]);
      // Neighboring dots on the same circle are separated by a chord, not an arc.
      const minRadius = group.length > 1 ? padding / Math.sin(Math.PI / group.length) : 0;
      const radius = Math.max(targetRadius(group[0]), minRadius, extent + padding);
      const angleOf = (node: GraphNode) => Math.atan2(node.y - CY, node.x - CX);
      group.sort((a, b) => angleOf(a) - angleOf(b));
      const start = angleOf(group[0]);
      group.forEach((node, i) => {
        const angle = start + 2 * Math.PI * i / group.length;
        node.x = CX + radius * Math.cos(angle);
        node.y = CY + radius * Math.sin(angle);
      });
      extent = radius + padding;
    }
  }
  // Fit peripheral nodes without shrinking the spacing below their hit areas.
  if (isolated.length) {
    const padding = clearance(isolated[0]);
    const spacing = 2 * padding;
    const minimum = Math.max(MIN_RING_RADIUS, extent + padding);
    const capacity = (radius: number) => Math.floor(Math.PI / Math.asin(Math.min(1, padding / radius)));
    let outer = Math.max(OUTER_RADIUS, minimum);
    let room = 0;
    for (let r = outer; r >= minimum && room < isolated.length; r -= spacing) room += capacity(r);
    while (room < isolated.length) { outer += spacing; room += capacity(outer); }
    let index = 0;
    for (let ring = 0; index < isolated.length; ring++) {
      const radius = outer - ring * spacing;
      const count = Math.min(isolated.length - index, capacity(radius));
      for (let j = 0; j < count; j++) {
        const angle = 2 * Math.PI * (j + (ring % 2) * .5) / count;
        const node = isolated[index++];
        node.x = CX + radius * Math.cos(angle);
        node.y = CY + radius * Math.sin(angle);
      }
    }
    extent = outer + padding;
  }
  const extra = Math.max(0, Math.ceil(extent + 20 - CY));
  const width = 2 * (CX + extra), height = 2 * (CY + extra);
  const edges = visibleLinks.filter(link => byId.has(link.from) && byId.has(link.to))
    .map(link => ({ from: byId.get(link.from)!, to: byId.get(link.to)!, type: link.type }));
  return { nodes, edges, width, height, viewBox: `${-extra} ${-extra} ${width} ${height}` };
}
