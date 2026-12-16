import test from 'node:test';
import assert from 'node:assert/strict';
import { galaxyLayout, projectGalaxy } from './galaxy-layout.ts';
const pages = ['core', 'a', 'b', 'isolated', 'ambiguous', 'ambiguous'].map((slug,i) => ({slug,sourceId:String(i)}));
const links = [['core','a'],['b','core'],['a','core'],['a','a'],['core','missing'],['core','ambiguous']].map(([from,to])=>({from,to}));
test('each page has a sphere; only distinct, unambiguous visible neighbors affect size and heat',()=>{
  const {nodes,edges} = galaxyLayout({pages,links});
  assert.deepEqual(nodes.map(n=>n.degree),[2,1,1,0,0,0]); assert.equal(edges.length,2);
  for(const key of ['radius','heat']) assert.ok(nodes[0][key]>nodes[1][key] && nodes[1][key]>nodes[3][key]);
  assert.deepEqual(galaxyLayout({pages:[...pages].reverse(),links}).nodes.reverse(),nodes);
});
test('orbit changes depth and projection, zoom scales the apparent sphere',()=>{
  const {nodes} = galaxyLayout({pages,links:[]});
  const view=(yaw,zoom)=>projectGalaxy(nodes,yaw,.8,zoom,800,500);
  assert.notEqual(view(0,1)[0].depth,view(1,1)[0].depth);
  assert.notEqual(view(0,1)[0].x,view(1,1)[0].x);
  assert.ok(view(0,2)[0].r>view(0,1)[0].r);
});
