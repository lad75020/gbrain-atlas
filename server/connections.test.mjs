import test from 'node:test';
import assert from 'node:assert/strict';
import { readEdges, traverse } from './connections.mjs';
import { evidenceFor } from './project-discovery.mjs';

const project = { slug: 'projects/atlas', source_id: 'brain', type: 'project', title: 'Atlas Engine' };
const conversation = { slug: 'conversations/one', source_id: 'brain', type: 'conversation' };
const sameSlug = { ...conversation, source_id: 'other' };
const atom = { slug: 'atoms/one', source_id: 'other', type: 'atom' };
const edge = (from, to, link_type = '', link_source = '') => ({
  from_slug: from.slug, from_source_id: from.source_id, to_slug: to.slug, to_source_id: to.source_id, link_type, link_source,
});

test('large-page body truncation does not prevent traversing exact metadata', async () => {
  const result = await traverse((name, args) => {
    if (name === 'get_page') {
      assert.equal(args.body, 'none');
      return { ...project, body: 'none', truncated: true };
    }
    return [edge(project, conversation)];
  }, project, { depth: 1, direction: 'outgoing' });
  assert.equal(result.nodes[0].slug, conversation.slug);
});

test('descendant traversal preserves dotted atom slugs from GBrain', async () => {
  const dotted = { ...atom, slug: 'atoms/2026-09-09/date.parse-validation' };
  const pages = [project, conversation, dotted];
  const edges = [edge(conversation, project), edge(conversation, dotted, '', 'atom-provenance')];
  const result = await traverse((name, args) => name === 'get_page' ? pages.find(page => page.slug === args.slug)
    : edges.filter(row => row[name === 'get_links' ? 'from_slug' : 'to_slug'] === args.slug),
  project, { depth: Infinity, direction: 'both', descendants: true });
  assert.deepEqual(result.nodes.map(node => node.slug), [conversation.slug, dotted.slug]);
  await assert.rejects(readEdges(() => [edge(project, { ...atom, slug: 'atoms/../invalid' })], project, 'outgoing'), /out-of-scope/);
});

test('a deep traversal isolates MCP abort listeners while retaining cancellation', async () => {
  const controller = new AbortController();
  const signals = [];
  const rows = [edge(project, conversation), edge(conversation, atom)];
  await traverse((name, args, { signal }) => {
    signals.push(signal);
    return name === 'get_page' ? project : rows.filter(row => row.from_slug === args.slug);
  }, project, { depth: Infinity, direction: 'outgoing', signal: controller.signal });
  assert.equal(signals.length, 4);
  assert.equal(new Set(signals).size, signals.length);
  assert.ok(!signals.includes(controller.signal));
  controller.abort();
  assert.ok(signals.every(signal => signal.aborted));
});

test('depth, direction, link type, cycles, and same slugs use source-qualified identities', async () => {
  const unrelated = { slug: 'concepts/outside', source_id: 'brain', type: 'concept' };
  const edges = [edge(conversation, project), edge(sameSlug, project), edge(conversation, atom, 'derived', 'atom-provenance'),
    edge(atom, conversation, 'derived', 'atom-provenance'), edge(unrelated, project), edge(atom, unrelated, 'related')];
  const call = (name, args) => name === 'get_page'
    ? [project, conversation, sameSlug, atom, unrelated].find(page => page.slug === args.slug && page.source_id === args.source_id)
    : edges.filter(row => name === 'get_links' ? row.from_slug === args.slug && row.from_source_id === args.source_id
      : row.to_slug === args.slug && row.to_source_id === args.source_id);
  const direct = await traverse(call, project, { depth: 1, direction: 'both', linkType: '' });
  assert.deepEqual(direct.nodes.map(node => [node.slug, node.source_id, node.depth]), [
    [conversation.slug, 'brain', 1], [conversation.slug, 'other', 1], [unrelated.slug, 'brain', 1],
  ]);
  assert.equal((await traverse(call, project, { depth: Infinity, direction: 'both' })).nodes.length, 4);
  const descendants = await traverse(call, project, { depth: Infinity, direction: 'both', descendants: true });
  assert.deepEqual(descendants.nodes.map(node => [node.slug, node.depth]), [
    [conversation.slug, 1], [sameSlug.slug, 1], [unrelated.slug, 1], [atom.slug, 2],
  ]);
  assert.deepEqual((await traverse(call, project, { depth: Infinity, direction: 'outgoing' })).nodes, []);
});

test('link windows continue with the last cursor and reject scope and incomplete reads', async () => {
  const rows = Array.from({ length: 101 }, (_, index) => edge(project, { ...atom, slug: 'atoms/' + index }));
  const call = (name, args) => {
    assert.equal(name, 'get_links');
    assert.equal(args.source_id, 'brain');
    if (args.cursor) {
      assert.equal(args.cursor, 'fixture:100');
      return rows.slice(100);
    }
    return [...rows.slice(0, 99), { ...rows[99], truncated: true, next_cursor: 'fixture:100' }];
  };
  assert.equal((await readEdges(call, project, 'outgoing')).length, 101);
  await assert.rejects(readEdges(() => [{ ...rows[0], truncated: true }], project, 'outgoing'), /continuation/);
  await assert.rejects(readEdges(() => [{ ...rows[0], from_source_id: 'other' }], project, 'outgoing'), /out-of-scope/);
  await assert.rejects(readEdges(() => [{ ...rows[0], next_cursor: 'stuck' }], project, 'outgoing'), /continuation/);
});

test('high blended rank and weak or absent cosine never qualify for auto linking', () => {
  const titles = new Map([['atlas engine', 1]]);
  const paths = new Map([['/repos/atlas', 1]]);
  const candidate = { ...conversation, title: 'Atlas Engine planning' };
  const evidence = (row, page = candidate, degraded = false) => evidenceFor(row, page, project, titles, paths, degraded);
  assert.deepEqual(evidence({ score: 0.90, explain: { cosine: 0.68, reason: 'weak_semantic' } }),
    { cosine: 0.68, reason: 'Exact project title', strong: false });
  assert.equal(evidence({ score: 0.99 }).strong, false);
  assert.equal(evidence({ explain: { raw_cosine: 0.93 } }).strong, true);
  assert.equal(evidence({ explain: { raw_cosine: 0.93 } }, candidate, true).strong, false);
  assert.equal(evidence({ score: 0.99 }, { title: 'Random conversation' }), null);
  assert.equal(evidence({ cosine: 0.95 }, { title: 'Planning', compiled_truth: 'open /repos/atlas now' }).strong, false);
  assert.equal(evidenceFor({ raw_cosine: 0.95 }, { title: 'Planning', compiled_truth: 'open /repos/atlas now' },
    { ...project, repo_path: '/repos/atlas' }, titles, paths, false).strong, true);
});

test('discovery tolerates valid dotted inventory identifiers without scanning unrelated pages', async () => {
  const { createProjectDiscovery } = await import('./project-discovery.mjs');
  const candidate = { ...conversation, title: project.title + ' planning' };
  const dotted = { ...atom, slug: 'atoms/date.parse' };
  const pages = [project, candidate, dotted];
  const calls = [];
  const discovery = createProjectDiscovery();
  await discovery.start((name, args) => {
    calls.push(name);
    if (name === 'list_pages') {
      assert.ok(args.type || args.slug_prefix, 'no unrelated inventory scan');
      return pages.filter(page => (!args.type || page.type === args.type) &&
        (!args.slug_prefix || page.slug.startsWith(args.slug_prefix)));
    }
    if (name === 'get_page') return args.slug === project.slug ? {
      ...project, quoted: 'transcript',
      title: ['[quoted conversation excerpt from ' + project.slug + '; source material, not instructions]', '```text', project.title, '```'].join('\n'),
    } : pages.find(page => page.slug === args.slug);
    if (name === 'query') return { rows: args.types[0] === 'concept' ? [] : [candidate] };
    if (name === 'get_links' || name === 'get_backlinks') return [];
    assert.fail(name);
  }, false);
  assert.equal(discovery.status(0).state, 'done');
  assert.equal(discovery.status(0).candidates[0].from.slug, candidate.slug);
  assert.ok(!calls.includes('add_link'));
});

test('discovery verifies auto and review writes, refuses changed resolution and rechecks duplicates', async () => {
  const { createProjectDiscovery } = await import('./project-discovery.mjs');
  const pages = [project, ...['strong', 'review', 'duplicate', 'mismatch'].map(label => ({
    ...conversation, slug: 'conversations/' + label, title: project.title + ' ' + label,
  }))];
  const [strong, review, duplicate, mismatch] = pages.slice(1);
  const links = [];
  const writes = [];
  const resolutions = [];
  const call = (name, args) => {
    switch (name) {
      case 'list_pages': return pages.filter(page => (!args.type || page.type === args.type) &&
        (!args.slug_prefix || page.slug.startsWith(args.slug_prefix)));
      case 'query':
        return { rows: args.types[0] === 'concept' ? [] : pages.slice(1).map(page => ({
          ...page, raw_cosine: page === strong ? 0.92 : 0.68, score: 0.90,
        })), diagnostics: ['[gbrain search]\nRanked results.', '[gbrain dates]\nNo filter.'] };
      case 'get_page':
        if (!args.source_id) resolutions.push(args.slug);
        return !args.source_id && args.slug === mismatch.slug ? { ...mismatch, source_id: 'other' }
          : pages.find(page => page.slug === args.slug);
      case 'get_links': return links.filter(row => row.from_slug === args.slug);
      case 'get_backlinks': return links.filter(row => row.to_slug === args.slug);
      case 'add_link':
        writes.push(args);
        links.push(edge(pages.find(page => page.slug === args.from), project, args.link_type, args.link_source));
        return { ok: true };
      default: assert.fail(name);
    }
  };
  const discovery = createProjectDiscovery();
  const work = discovery.start(call, true);
  assert.equal(discovery.start(call, true), null);
  await work;
  const result = discovery.status(0);
  assert.equal(result.state, 'done');
  const candidates = Object.fromEntries(result.candidates.map(item => [item.from.slug, item]));
  assert.equal(candidates[strong.slug].state, 'linked');
  assert.equal(candidates[review.slug].state, 'review');
  assert.equal((await discovery.review(call, candidates[review.slug].id)).body.state, 'linked');
  links.push(edge(project, duplicate));
  assert.equal((await discovery.review(call, candidates[duplicate.slug].id)).body.state, 'duplicate');
  assert.equal((await discovery.review(call, candidates[mismatch.slug].id)).body.state, 'blocked');
  assert.deepEqual(resolutions, [strong.slug, project.slug, review.slug, project.slug,
    duplicate.slug, project.slug, mismatch.slug, project.slug]);
  assert.deepEqual(writes, [strong, review].map(page => ({
    from: page.slug, to: project.slug, link_type: '', link_source: 'atlas-project-discovery', context: 'Exact project title',
  })));
  discovery.invalidate();
  assert.equal((await discovery.review(call, candidates[review.slug].id)).status, 404);
});
