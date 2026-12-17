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
const MIN_RING_RADIUS = 100;
const strokeAllowance = 2;

function placeRings(group: GraphNode[], firstRadius: number, padding: number, startAngle: number) {
  let index = 0;
  let extent = 0;
  for (let ring = 0; index < group.length; ring++) {
    // Radial spacing alone keeps hit areas on adjacent rings separated.
    const radius = firstRadius + ring * 2 * padding;
    // A neighbor's chord must span two hit-area radii.
    const capacity = Math.floor(Math.PI / Math.asin(Math.min(1, padding / radius)));
    const count = Math.min(group.length - index, capacity);
    for (let j = 0; j < count; j++) {
      const angle = startAngle + 2 * Math.PI * (j + (ring % 2) * .5) / count;
      const node = group[index++];
      node.x = CX + radius * Math.cos(angle);
      node.y = CY + radius * Math.sin(angle);
    }
    extent = radius + padding;
  }
  return extent;
}

export function arrangeGraph(pages: Page[], knownLinks: Link[], visibleLinks: Link[], mostLinksOutside = false) {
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
  if (mostLinksOutside && connected.length && isolated.length) {
    extent = placeRings(isolated, 16, clearance(isolated[0]), 0);
  }
  if (connected.length) {
    const innerLimit = 155;
    const targetRadius = (node: GraphNode) => {
      if (maxDegree === 1) return 35;
      const count = degree.get(node.id)!;
      const rank = mostLinksOutside ? count - 1 : maxDegree - count;
      return 16 + rank / (maxDegree - 1) * (innerLimit - 16);
    };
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
    const angleOf = (node: GraphNode) => Math.atan2(node.y - CY, node.x - CX);
    for (const count of [...rings.keys()].sort((a, b) => mostLinksOutside ? a - b : b - a)) {
      const group = rings.get(count)!;
      const padding = clearance(group[0]);
      const radius = Math.max(targetRadius(group[0]), extent + padding);
      group.sort((a, b) => angleOf(a) - angleOf(b));
      extent = placeRings(group, radius, padding, angleOf(group[0]));
    }
  }
  if (isolated.length && (!mostLinksOutside || !connected.length)) {
    const padding = clearance(isolated[0]);
    placeRings(isolated, Math.max(MIN_RING_RADIUS, extent + padding), padding, 0);
  }
  let overflow = 0;
  for (const node of nodes) {
    const margin = clearance(node) + 20;
    overflow = Math.max(overflow, Math.abs(node.x - CX) + margin - CX, Math.abs(node.y - CY) + margin - CY);
  }
  const extra = Math.ceil(overflow);
  const width = 2 * (CX + extra), height = 2 * (CY + extra);
  const edges = visibleLinks.filter(link => byId.has(link.from) && byId.has(link.to))
    .map(link => ({ from: byId.get(link.from)!, to: byId.get(link.to)!, type: link.type }));
  return { nodes, edges, width, height, viewBox: `${-extra} ${-extra} ${width} ${height}` };
}
