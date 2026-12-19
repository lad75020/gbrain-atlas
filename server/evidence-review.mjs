import { validGraphSlug } from './connections.mjs';
import { validSource } from './malformed-pages.mjs';

const limit = 20;
const severities = ['low', 'medium', 'high'];
const unavailable = { state: 'unavailable', message: 'GBrain could not provide readable evidence for this request.' };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const id = value => count(value) && value > 0 ? value : null;

function bounds(truncated = false) {
  return {
    get truncated() { return truncated; },
    text(value, max = 300) {
      if (typeof value !== 'string') return null;
      if (value.length > max) truncated = true;
      return value.slice(0, max);
    },
    rows(value, max, project) {
      if (!Array.isArray(value)) throw new Error('Expected evidence rows');
      if (value.length > max) truncated = true;
      return value.slice(0, max).map(project);
    },
  };
}

function conflicts(raw, { slug, source_id }) {
  if (raw.protocol_version !== 1 || raw.slug !== slug || typeof raw.truncated !== 'boolean' ||
      !Array.isArray(raw.conflicts) || !['pages', 'paragraphs', 'facts'].every(key => count(raw.scanned?.[key]))) return unavailable;
  if (raw.found === false && raw.entity === null && raw.conflicts.length === 0 && !raw.truncated) {
    return { state: 'not_found' };
  }
  const entity = raw.entity;
  if (raw.found !== true || entity?.slug !== slug || entity.source_id !== source_id || typeof entity.page !== 'boolean') return unavailable;

  const bounded = bounds(raw.truncated);
  const title = bounded.text(entity.title);
  const groups = bounded.rows(raw.conflicts, limit, group => {
    if (typeof group?.attribute !== 'string' || !['text', 'dimension', 'claim'].includes(group.kind) ||
        !Array.isArray(group.values) || group.values.length < 2) throw new Error('Invalid conflict group');
    return {
      attribute: bounded.text(group.attribute), kind: group.kind,
      values: bounded.rows(group.values, 12, value => {
        if (typeof value?.value !== 'string' || !Array.isArray(value.citations) || !value.citations.length) {
          throw new Error('Invalid conflict value');
        }
        return {
          value: bounded.text(value.value, 500), newest_event_ts: bounded.text(value.newest_event_ts, 64),
          change_cue: value.change_cue === true,
          citations: bounded.rows(value.citations, 5, cite => {
            if (cite?.source_id !== source_id || typeof cite.quote !== 'string') throw new Error('Invalid citation');
            return {
              source_id, page_slug: bounded.text(cite.page_slug), paragraph_id: bounded.text(cite.paragraph_id),
              anchor: bounded.text(cite.anchor, 640), fact_id: id(cite.fact_id), timeline_id: id(cite.timeline_id),
              event_ts: bounded.text(cite.event_ts, 64), quote: bounded.text(cite.quote, 500),
            };
          }),
        };
      }),
    };
  });
  const { pages, paragraphs, facts } = raw.scanned;
  return { state: groups.length ? 'ready' : 'empty', value: {
    kind: 'conflicts', entity: { slug, source_id, title, page: entity.page },
    groups, scanned: { pages, paragraphs, facts }, truncated: bounded.truncated,
  } };
}

function contradictions(raw, { slug, severity }) {
  if (!Array.isArray(raw.contradictions)) return unavailable;
  if (raw.contradictions.length === 0 && raw.run_id === undefined && raw.ran_at === undefined &&
      !('total_visible' in raw) && !('total_in_run' in raw) &&
      typeof raw.note === 'string' && raw.note.startsWith('No probe runs in the last 30 days;')) {
    return { state: 'no_run' };
  }
  // Both Atlas MCP transports dispatch with remote read policy. A scoped reply
  // has total_visible and source-qualified sides. Reject unscoped report text.
  if ('total_in_run' in raw || !count(raw.total_visible) || raw.total_visible < raw.contradictions.length ||
      typeof raw.run_id !== 'string' || !raw.run_id || typeof raw.ran_at !== 'string' || !Number.isFinite(Date.parse(raw.ran_at)) ||
      (raw.total_visible > 0 && raw.contradictions.length === 0)) return unavailable;
  const bounded = bounds(raw.truncated === true || raw.total_visible > raw.contradictions.length);
  const side = member => {
    if (!validSource(member?.source_id) || typeof member.slug !== 'string' || !member.slug ||
        typeof member.text !== 'string' || !(id(member.chunk_id) || id(member.take_id))) throw new Error('Invalid finding side');
    return {
      source_id: member.source_id, slug: bounded.text(member.slug), text: bounded.text(member.text, 2000),
      ...((member.slug.length > 300 || !validGraphSlug(member.slug)) && { pageLinkUnavailable: true }),
      chunk_id: id(member.chunk_id), take_id: id(member.take_id), take_row_num: id(member.take_row_num),
      effective_date: bounded.text(member.effective_date, 64), effective_date_source: bounded.text(member.effective_date_source),
      holder: bounded.text(member.holder), trust_tier: bounded.text(member.trust_tier, 64),
    };
  };
  const slugFilter = slug?.toLowerCase().normalize('NFC');
  const findings = bounded.rows(raw.contradictions, limit, finding => {
    if (!severities.includes(finding?.severity) || typeof finding.axis !== 'string' ||
        (severity && finding.severity !== severity)) throw new Error('Invalid stored finding');
    const a = side(finding.a);
    const b = side(finding.b);
    if (slugFilter && ![finding.a, finding.b].some(member => member.slug.toLowerCase().normalize('NFC').includes(slugFilter))) {
      throw new Error('Finding outside slug filter');
    }
    return {
      verdict: bounded.text(finding.verdict, 64),
      axis: bounded.text(finding.axis, 600), severity: finding.severity, a, b,
    };
  });
  const ran_at = bounded.text(raw.ran_at, 64);
  return { state: findings.length ? 'ready' : 'empty', value: {
    kind: 'contradictions', findings, run_id: bounded.text(raw.run_id, 64), ran_at, total_visible: raw.total_visible, truncated: bounded.truncated,
  } };
}

export async function evidenceReview(brain, query, signal, body) {
  if (!object(query) || body !== undefined) return { state: 'invalid', message: 'Use review query parameters.' };
  const { mode, slug, sourceId, severity } = query;
  const isConflict = mode === 'conflicts';
  const allowed = isConflict ? ['mode', 'slug', 'sourceId'] : ['mode', 'slug', 'severity'];
  if (!Object.keys(query).every(key => allowed.includes(key)) ||
      !(isConflict ? validGraphSlug(slug) && validSource(sourceId) : mode === 'contradictions' &&
        (slug === undefined || (typeof slug === 'string' && /^[\p{L}\p{N}\p{M}._/-]{1,300}$/u.test(slug))) &&
        (severity === undefined || severities.includes(severity)))) {
    return { state: 'invalid', message: isConflict
      ? 'Enter an exact Source ID and entity slug.' : 'Use a valid slug filter and severity.' };
  }
  const name = isConflict ? 'find_conflicts' : 'find_contradictions';
  const args = isConflict ? { slug, source_id: sourceId, limit } : { ...(slug && { slug }), ...(severity && { severity }), limit };
  try {
    signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
    if (!(await brain.tools({ signal })).has(name)) return unavailable;
    const raw = await brain.call(name, args, { signal, toolEnvelope: true, strict: true });
    if (!object(raw) || 'error' in raw || 'code' in raw) return unavailable;
    return isConflict ? conflicts(raw, args) : contradictions(raw, args);
  } catch {
    return unavailable;
  }
}
