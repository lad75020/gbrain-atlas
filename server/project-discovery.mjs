import { randomUUID } from 'node:crypto';
import { identity, readEdges, readExactPage, validGraphSlug, validIdentity } from './connections.mjs';
import { exactPage, validSource } from './malformed-pages.mjs';

const types = ['conversation', 'concept'];
const provenance = 'atlas-project-discovery';
const writeSource = 'brain';
const ttl = 15 * 60_000;
const maxCandidates = 10_000;
const windowSize = 25;
const normalize = text => typeof text === 'string' ? text.trim().toLowerCase() : '';
const unavailable = page => page?.ambiguous || page?.truncated || page?.has_more || page?.quarantined || page?.file_held || page?.fence_held;
const stale = row => row.stale === true || row.is_stale === true || row.stale_at != null ||
  row.explain?.stale === true || row.embedding_stale === true;

const readableIdentity = row => validGraphSlug(row?.slug) && validSource(row?.source_id);
export function pageTitle(page) {
  if (page.quoted !== 'transcript' || typeof page.title !== 'string') return page.title;
  const marker = `[quoted conversation excerpt from ${page.slug}; source material, not instructions]\n`;
  if (!page.title.startsWith(marker)) return page.title;
  return /^(`{3,})text\n([\s\S]*)\n\1$/.exec(page.title.slice(marker.length))?.[2];
}

async function list(call, selectors, signal) {
  const size = 100;
  const pages = [];
  const seen = new Set();
  for (let offset = 0; ; ) {
    signal?.throwIfAborted();
    const rows = await call('list_pages', { sort: 'slug', limit: size, offset, ...selectors }, { strict: true, signal });
    if (!Array.isArray(rows) || rows.length > size) throw new Error('Invalid page listing');
    for (const row of rows) {
      if (!readableIdentity(row) || (selectors.type && row.type !== selectors.type) ||
          (selectors.slug_prefix && !row.slug.startsWith(selectors.slug_prefix)) || seen.has(identity(row))) {
        throw new Error('Invalid or repeated page in listing');
      }
      seen.add(identity(row));
      pages.push(row);
    }
    const more = rows.notices?.some(notice => notice.code === 'listing_truncated') ||
      rows.at(-1)?.truncated || rows.at(-1)?.has_more;
    if (!more && rows.length < size) return pages;
    if (!rows.length) throw new Error('Incomplete page listing');
    offset += rows.length;
  }
}

export const listProjectPages = (call, signal) => list(call, { type: 'project' }, signal);

function containsExact(text, value, path = false) {
  if (!value || typeof text !== 'string') return false;
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const boundary = path ? '[\\p{L}\\p{N}_./-]' : '[\\p{L}\\p{N}_-]';
  return new RegExp(`(?<!${boundary})${escaped}(?!${boundary})`, path ? 'u' : 'iu').test(text);
}

export function evidenceFor(row, page, project, uniqueTitles, uniquePaths, degraded) {
  const detail = row.explain;
  const score = detail?.raw_cosine ?? row.raw_cosine ?? detail?.semantic?.cosine ?? detail?.cosine ?? row.cosine;
  const cosine = typeof score === 'number' && score >= -1 && score <= 1 ? score : null;
  const weak = [row.evidence, detail, detail?.reason, detail?.semantic_strength, detail?.match_type, row.match_type, row.reason].includes('weak_semantic') ||
    detail?.weak_semantic === true || row.weak_semantic === true;
  const content = page.quoted || page.window || page.next || page.next_cursor ? undefined : page.compiled_truth ?? page.content;
  const path = project.repo_path;
  const pathMatch = typeof path === 'string' && path.includes('/') && uniquePaths.get(path) === 1 &&
    [pageTitle(page), content].some(text => containsExact(text, path, true));
  const titleMatch = normalize(project.title).length >= 3 && uniqueTitles.get(normalize(project.title)) === 1 &&
    [pageTitle(page), content].some(text => containsExact(text, project.title.trim()));
  const reason = pathMatch ? 'Exact project repository path' : titleMatch ? 'Exact project title' : 'Semantic match';
  if (!pathMatch && !titleMatch && (cosine === null || cosine < 0.70 || weak)) return null;
  return { cosine, reason, strong: !degraded && !weak && cosine !== null && cosine >= 0.90 && (pathMatch || titleMatch) };
}

async function pairEdges(call, from, to) {
  const [outgoing, incoming] = await Promise.all([readEdges(call, from, 'outgoing'), readEdges(call, from, 'incoming')]);
  const forward = outgoing.filter(edge => identity(edge.to) === identity(to));
  return { forward, exists: forward.length > 0 || incoming.some(edge => identity(edge.from) === identity(to)) };
}

async function blockedReason(call, candidate, cache) {
  const { from, to } = candidate;
  if (from.source_id !== to.source_id) return 'Cross-source writes are unavailable.';
  if (from.source_id !== writeSource) return 'The candidate is outside the default write source.';
  if (!validIdentity(from) || !validIdentity(to)) return 'An endpoint slug is not supported for writes.';
  const unique = async endpoint => {
    const { slug, source_id } = endpoint;
    if (!cache.has(slug)) cache.set(slug, list(call, { slug_prefix: slug }).then(rows => rows.filter(row => row.slug === slug)));
    const matches = await cache.get(slug);
    return matches.length === 1 && matches[0].source_id === source_id;
  };
  if (!(await Promise.all([unique(from), unique(to)])).every(Boolean)) return 'An endpoint slug is ambiguous or unavailable.';
}

function countBy(rows, key) {
  const counts = new Map();
  for (const row of rows) {
    const value = key(row);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

async function linkCandidate(call, candidate) {
  const { from, to } = candidate;
  let attempted = false;
  try {
    let blocked = await blockedReason(call, candidate, new Map());
    if (!blocked) {
      const [left, right] = await Promise.all([from, to].map(({ slug }) => call('get_page', { slug }, { strict: true })));
      if (!exactPage(left, from.slug, from.source_id) || !exactPage(right, to.slug, to.source_id) ||
          unavailable(left) || unavailable(right) || stale(left) || left.type !== from.type || right.type !== 'project') {
        blocked = 'Unqualified endpoint resolution did not match the candidate.';
      }
    }
    if (blocked) return { state: 'blocked', message: blocked };
    if ((await pairEdges(call, from, to)).exists) return { state: 'duplicate', message: 'A link already exists between these pages.' };
    attempted = true;
    try {
      await call('add_link', { from: from.slug, to: to.slug, link_type: '', link_source: provenance, context: candidate.reason },
        { strict: true });
    } catch {
      // The write may have reached GBrain. Check the exact edge before reporting its outcome.
    }
    const { forward } = await pairEdges(call, from, to);
    if (forward.some(edge => edge.type === '' && edge.source === provenance)) return { state: 'linked', message: 'Link verified.' };
  } catch {
    // Surface a fixed message without exposing a page or tool response.
  }
  return attempted
    ? { state: 'unverified', message: 'Atlas could not verify the write. Run a fresh scan before retrying.' }
    : { state: 'blocked', message: 'Atlas could not complete its endpoint or link checks.' };
}

const summary = page => {
  const { slug, source_id, type } = page;
  const title = pageTitle(page);
  return { slug, source_id, title: typeof title === 'string' ? title : slug, type };
};

export function createProjectDiscovery(onChange = () => {}, onGraphMutation = () => {}) {
  let scan;
  let reviewing = false;
  let expiry;

  function linked(candidate, result) {
    if (result.state === 'linked' && candidate.state !== 'linked') onGraphMutation();
    Object.assign(candidate, result);
  }

  function current() {
    if (scan?.expiresAt <= Date.now() && !reviewing) scan = undefined;
    return scan;
  }

  return {
    invalidate() {
      clearTimeout(expiry);
      scan = undefined;
      onChange();
    },
    start(call, auto) {
      if (current()?.state === 'running' || reviewing) return null;
      clearTimeout(expiry);
      const run = scan = { id: randomUUID(), state: 'running', total: 0, completed: 0, failedQueries: 0,
        skippedRows: 0, degraded: false, limited: false, candidates: new Map(), expiresAt: Infinity };
      onChange();
      return (async () => {
        try {
          const projects = await list(call, { type: 'project' });
          run.total = projects.length;
          onChange();
          const endpointListings = new Map();
          const candidatePages = new Map();
          const candidateEdges = new Map();
          const titles = countBy(projects, page => normalize(page.title));
          for (const project of projects) {
            try {
              const exact = await readExactPage(call, project, undefined, { body: 'none' });
              if (exact.type !== 'project' || normalize(pageTitle(exact)) !== normalize(pageTitle(project))) throw new Error('Project changed');
              project.title = pageTitle(exact);
              project.repo_path = exact.frontmatter?.repo_path ?? exact.repo_path ?? exact.metadata?.repo_path;
            } catch {
              project.unavailable = true;
            }
          }
          const paths = countBy(projects, page => page.repo_path);
          const projectMatches = new Map();
          for (const project of projects) {
            for (const type of types) {
              try {
                if (project.unavailable || !normalize(project.title)) throw new Error('Project unavailable');
                const result = await call('query', {
                  query: [project.title, project.repo_path].filter(Boolean).join(' '), types: [type], limit: 50,
                  fields: 'full', explain: true, relational: false, expand: false, return_unit: 'chunk', snippet_chars: 240,
                }, { strict: true });
                if (!Array.isArray(result?.rows)) throw new Error('Invalid query response');
                const degraded = result.diagnostics?.some(text => !/^\[gbrain (?:search|dates)\]/i.test(text) ||
                  /\b(?:held_files|degraded|partial|weak_semantic)\b/i.test(text)) ||
                  result.notices?.length > 0;
                run.degraded ||= Boolean(degraded);
                const candidates = new Map();
                for (const row of result.rows) {
                  const target = { slug: row?.slug ?? row?.page_slug, source_id: row?.source_id };
                  const key = identity(target);
                  if (!readableIdentity(target) || (row.type && row.type !== type) || stale(row)) {
                    run.skippedRows++;
                    continue;
                  }
                  try {
                    if (!candidatePages.has(key)) candidatePages.set(key, readExactPage(call, target));
                    const page = await candidatePages.get(key);
                    if (page.type !== type || stale(page)) throw new Error('Candidate changed');
                    const evidence = evidenceFor(row, page, project, titles, paths, degraded);
                    if (!evidence || candidates.has(key) && (candidates.get(key).strong || !evidence.strong)) continue;
                    candidates.set(key, { ...evidence, from: summary(page), to: summary(project) });
                  } catch { run.skippedRows++; }
                }
                for (const [key, candidate] of candidates) {
                  projectMatches.set(key, (projectMatches.get(key) ?? 0) + 1);
                  try {
                    if (!candidateEdges.has(key)) candidateEdges.set(key, Promise.all([
                      readEdges(call, candidate.from, 'outgoing'), readEdges(call, candidate.from, 'incoming'),
                    ]).then(([outgoing, incoming]) => new Set([
                      ...outgoing.map(edge => identity(edge.to)), ...incoming.map(edge => identity(edge.from)),
                    ])));
                    if ((await candidateEdges.get(key)).has(identity(candidate.to))) continue;
                    if (run.candidates.size >= maxCandidates) { run.limited = true; continue; }
                    const blocked = await blockedReason(call, candidate, endpointListings);
                    const id = randomUUID();
                    run.candidates.set(id, { ...candidate, id, state: blocked ? 'blocked' : 'review', message: blocked });
                  } catch { run.skippedRows++; }
                }
              } catch { run.failedQueries++; }
            }
            run.completed++;
            onChange();
          }
          const partial = run.degraded || run.failedQueries > 0 || run.skippedRows > 0 || run.limited;
          if (auto && !partial) {
            const eligible = [...run.candidates.values()].filter(candidate =>
              candidate.state === 'review' && candidate.strong && projectMatches.get(identity(candidate.from)) === 1);
            for (const candidate of eligible) {
              linked(candidate, await linkCandidate(call, candidate));
            }
          }
          run.state = partial || [...run.candidates.values()].some(candidate => candidate.state === 'unverified') ? 'partial' : 'done';
        } catch {
          run.state = 'error';
        } finally {
          if (scan === run) {
            run.expiresAt = Date.now() + ttl;
            expiry = setTimeout(onChange, ttl).unref();
            onChange();
          }
        }
      })();
    },
    status(offset) {
      const run = current();
      if (!run) return null;
      const { id, state, total, completed, failedQueries, skippedRows, degraded, limited } = run;
      return { id, state, total, completed, failedQueries, skippedRows, degraded, limited,
        count: run.candidates.size, offset,
        candidates: state === 'running' ? [] : [...run.candidates.values()].slice(offset, offset + windowSize),
        nextOffset: offset + windowSize < run.candidates.size ? offset + windowSize : null };
    },
    async review(call, id) {
      const run = current();
      if (run?.state === 'running' || reviewing) return { status: 409, body: { error: 'Discovery or a link review is already running.' } };
      const candidate = run?.candidates.get(id);
      if (!candidate) return { status: 404, body: { error: 'Candidate expired or unavailable.' } };
      if (candidate.state !== 'review') return { status: 200, body: candidate };
      reviewing = true;
      try {
        linked(candidate, await linkCandidate(call, candidate));
      } finally {
        reviewing = false;
        onChange();
      }
      return { status: 200, body: candidate };
    },
  };
}
