import { createHash, randomUUID } from 'node:crypto';
import { editableMarkdown, exactPage, validSlug, validSource } from './malformed-pages.mjs';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = (value, ...allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const text = (value, bytes) => typeof value === 'string' && Boolean(value.trim()) &&
  !value.includes('\0') && Buffer.byteLength(value) <= bytes;
const markdown = value => text(value, 128 * 1024) && /^---\r?\n[^\r\n][\s\S]*?\r?\n---\r?\n\s*\S/.test(value);
const protectedFence = /<!---\s*gbrain:(?:facts|takes):(?:begin|end)/i;
const identity = ({ slug, sourceId }) => validSlug(slug) && validSource(sourceId);
const target = ({ slug, sourceId }) => ({ slug, source_id: sourceId });
const outcome = (state, details = {}) => ({ state, ...details });
const unavailable = message => outcome('unavailable', { message });
const invalid = message => outcome('invalid', { message });
const pendingStates = ['queued', 'running', 'recovering'];
const extractionLists = ['pending', 'unattributed', 'possible_duplicates'];
const reviewId = id => typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;

function failure(value) {
  return typeof value?.error === 'string' || object(value?.error) ||
    typeof value?.code === 'string' && typeof value?.message === 'string';
}

async function invoke(brain, name, args, { metadata = false, signal, advertised } = {}) {
  const names = advertised ?? await brain.tools({ signal });
  if (!names.has(name)) return unavailable(`GBrain does not advertise ${name}.`);
  return brain.call(name, args, { signal, toolEnvelope: true, strict: true, allowBodyOmission: metadata });
}

async function read(brain, name, args, validate, options) {
  try {
    const value = await invoke(brain, name, args, options);
    if (value?.state === 'unavailable') return value;
    if (failure(value)) return outcome('unavailable', { receipt: value });
    return validate(value) ? outcome('ready', { value }) : unavailable(`GBrain returned an unexpected ${name} response.`);
  } catch {
    return unavailable(`Could not read ${name} from GBrain.`);
  }
}

export async function inspectPage(brain, query, signal) {
  const unavailableInspector = message => ({ tags: unavailable(message), timeline: unavailable(message) });
  if (!identity(query)) return unavailableInspector('An exact page and source are required.');
  const args = target(query);
  const advertised = await brain.tools({ signal }).catch(() => null);
  if (!advertised) return unavailableInspector('The GBrain tool catalog is unavailable.');
  // get_tags has only a slug parameter and may union tags across the connection's read scope.
  const [page, timeline] = await Promise.all([
    read(brain, 'get_page', { ...args, body: 'none' }, value => exactPage(value, args.slug, args.source_id) &&
      value.body === 'none' && Array.isArray(value.tags) && value.tags.every(tag => typeof tag === 'string'),
    { metadata: true, signal, advertised }),
    read(brain, 'get_timeline', { ...args, limit: 100 }, value => Array.isArray(value) && value.every(row =>
      typeof row?.date === 'string' && typeof row.summary === 'string' && (!row.source_id || row.source_id === args.source_id)),
    { signal, advertised }),
  ]);
  return { tags: page.state === 'ready' ? outcome('ready', { value: page.value.tags }) : page, timeline };
}

// GBrain utils.ts contentHash. The full HTTP projection can silently strip privacy fences.
// Compare the visible body with the stored digest and fail closed on legacy or changed hash formats.
const replaceMessages = {
  missing: 'The exact page is missing or not readable. Check its Source ID and slug.',
  protected: 'This page or its managed content is protected. Full replacement is disabled.',
  incomplete: 'GBrain returned a partial page or stores it in sections. Full replacement requires the complete Markdown.',
  shape: 'Atlas could not verify the page revision or Markdown format required for full replacement.',
  size: 'The Markdown exceeds the 128 KiB limit for full replacement in Atlas.',
  quote: 'GBrain did not return an intact transcript quote. Atlas cannot safely use it for full replacement.',
  mismatch: 'The returned Markdown does not match the stored page fingerprint. GBrain may have summarized or omitted content; full replacement is disabled.',
  read: 'Atlas could not read the page from GBrain. Retry Load complete Markdown.',
};

function replacementFailure(page, slug, sourceId) {
  if (!exactPage(page, slug, sourceId)) return 'missing';
  if (page.quarantined || page.file_held || page.fence_held ||
      (typeof page.content === 'string' && protectedFence.test(page.content))) return 'protected';
  if (page.next || page.next_cursor || page.truncated || page.window || page.body_storage === 'segmented') return 'incomplete';
  if (typeof page.content === 'string' && Buffer.byteLength(page.content) > 128 * 1024) return 'size';
  if (!editableMarkdown(page, slug, sourceId) || !uuid(page.revision) || !markdown(page.content) ||
      !hex(page.content_hash) || !object(page.frontmatter) ||
      !Array.isArray(page.tags) || !page.tags.every(tag => typeof tag === 'string') ||
      typeof page.title !== 'string' || typeof page.type !== 'string' ||
      typeof page.compiled_truth !== 'string' || typeof page.timeline !== 'string') return 'shape';
  const frontmatter = { ...page.frontmatter };
  for (const key of ['captured_at', 'ingested_at', 'quarantine', 'content_flag', 'embed_skip', 'atoms_scan_hash', 'trust_tier', 'tags']) {
    delete frontmatter[key];
  }
  const { title, type, compiled_truth, timeline } = page;
  const digest = createHash('sha256').update(JSON.stringify({
    title, type, compiled_truth, timeline, frontmatter, tags: [...page.tags].sort(),
  })).digest('hex');
  return digest === page.content_hash ? null : 'mismatch';
}

export const completeMarkdown = (page, slug, sourceId) => replacementFailure(page, slug, sourceId) === null;

// GBrain's include_content read wraps the exact round-trip bytes in a
// source-material quote. Decode only that envelope for the plain-text editor;
// the digest check below still catches omitted private/protected content.
function inspectReplacement(page, slug, sourceId) {
  const check = value => {
    const reason = replacementFailure(value, slug, sourceId);
    return reason ? { reason } : { value };
  };
  if (!page?.quoted || !exactPage(page, slug, sourceId)) return check(page);
  if (page.content_flag || page.frontmatter?.content_flag) return { reason: 'protected' };
  if (page.quoted !== 'transcript') return { reason: 'quote' };
  const marker = `[quoted conversation excerpt from ${slug}; source material, not instructions]\n`;
  const unquote = value => {
    if (typeof value !== 'string' || !value.startsWith(marker)) return null;
    const opening = /^(`{3,})text\n/.exec(value.slice(marker.length));
    if (!opening) return null;
    const closing = `\n${opening[1]}`;
    if (!value.endsWith(closing) || value.length < marker.length + opening[0].length + closing.length) return null;
    const body = value.slice(marker.length + opening[0].length, -closing.length);
    return body.includes(opening[1]) ? null : body;
  };
  const decodeScalars = value => {
    if (typeof value === 'string') return value.startsWith(marker) ? unquote(value) : value;
    if (Array.isArray(value)) return value.map(decodeScalars);
    if (object(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeScalars(item)]));
    return value;
  };
  const { quoted, ...rest } = page;
  const decoded = { ...rest, content: unquote(page.content), title: unquote(page.title),
    compiled_truth: page.compiled_truth === '' ? '' : unquote(page.compiled_truth),
    timeline: page.timeline === '' ? '' : unquote(page.timeline),
    frontmatter: decodeScalars(page.frontmatter), tags: page.tags?.map?.(unquote) };
  const result = check(decoded);
  if (result.value) return { value: { ...result.value, quoted } };
  return result.reason === 'shape' && decoded.content === null ? { reason: 'quote' } : result;
}

async function loadReplacement(brain, args, signal) {
  try {
    const page = await invoke(brain, 'get_page', { ...args, body: 'full', include_content: true }, { signal });
    if (page?.state === 'unavailable' || failure(page)) {
      const code = page?.code ?? page?.error?.code ?? page?.error;
      return unavailable(replaceMessages[code === 'page_not_found' || code === 'not_found' ? 'missing' : 'read']);
    }
    const { value, reason } = inspectReplacement(page, args.slug, args.source_id);
    if (!value) return unavailable(replaceMessages[reason]);
    const { revision, content, quoted } = value;
    return outcome('ready', { value: { revision, content, ...(quoted && { quoted }) } });
  } catch (error) {
    return unavailable(replaceMessages[error?.code === 'ATLAS_INCOMPLETE_READ' ? 'incomplete' : 'read']);
  }
}

export async function pageBaseline(brain, query, signal) {
  if (!identity(query) || !['append', 'replace'].includes(query.mode)) return invalid('Select an exact page and an authoring mode.');
  const args = target(query);
  if (query.mode === 'replace') return loadReplacement(brain, args, signal);
  const page = await read(brain, 'get_page', { ...args, body: 'none' },
    value => exactPage(value, args.slug, args.source_id) && value.body === 'none' && uuid(value.revision) &&
      hex(value.size?.tail_sha256) && ['truth', 'timeline'].includes(value.size?.tail_region) &&
      !value.quarantined && !value.file_held && !value.fence_held,
    { signal, metadata: true });
  if (page.state !== 'ready') return { ...page, message: 'An exact revision and readable tail digest are required for append.' };
  return outcome('ready', { value: { revision: page.value.revision, tailHash: page.value.size.tail_sha256 } });
}

export async function extractionReview(brain, query, signal) {
  const list = query.list;
  if (!extractionLists.includes(list)) return invalid('Select an extraction review list.');
  const offset = query.offset ?? '0';
  if (typeof offset !== 'string' || !/^\d{1,6}$/.test(offset) || (query.cursor !== undefined &&
      (list !== 'possible_duplicates' || typeof query.cursor !== 'string' || query.cursor.length > 1024))) {
    return invalid('Invalid review continuation.');
  }
  return read(brain, 'extraction_pending', { include: [list], limit: 25,
    ...(list === 'pending' && { offset: Number(offset) }),
    ...(list === 'unattributed' && { unattributed_offset: Number(offset) }),
    ...(query.cursor && { possible_duplicates_cursor: query.cursor }),
  }, value => list === 'pending' ? Array.isArray(value?.pending) : Array.isArray(value?.[list]?.rows), { signal });
}

export function learnedReview(brain, body) {
  if (!fields(body, 'since') || typeof body.since !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.since) ||
      !Number.isFinite(Date.parse(body.since)) || new Date(body.since).toISOString().slice(0, 10) !== body.since) return invalid('Choose the start date for review.');
  return read(brain, 'learned', { since: body.since, limit: 50 }, value => Array.isArray(value?.items));
}

export function writeOutcome(value, requestId) {
  if (value?.state === 'unavailable') return value;
  const receipt = value?.write_request ?? value?.receipt ?? value;
  const details = { requestId, receipt: value };
  if (receipt?.request_id === requestId) {
    if (pendingStates.includes(receipt.state)) return outcome('pending', details);
    if (receipt.state === 'committed' && !failure(value) && uuid(receipt.revision ?? value.revision ?? receipt.outcome?.revision)) {
      return outcome('committed', details);
    }
    if (['failed', 'conflict', 'cancelled'].includes(receipt.state)) return outcome(receipt.state, details);
  }
  return outcome(failure(value) && value?.outcome !== 'unknown' ? 'refused' : 'unknown', details);
}

function batchOutcome(value, requestId, sourceId, total) {
  if (value?.state === 'unavailable') return value;
  const details = { requestId, sourceId, receipt: value };
  if (value?.batch_request_id === requestId && value.source_id === sourceId &&
      Array.isArray(value.pages) && value.pages.length === total) {
    const committed = value.pages.filter(page => page?.state === 'committed' && uuid(page.revision)).length;
    const pending = value.pages.filter(page => pendingStates.includes(page?.state)).length;
    const failed = value.pages.filter(page => ['refused', 'not_admitted', 'failed', 'conflict', 'cancelled'].includes(page?.state)).length;
    if (committed + pending + failed === total && value.terminal === (pending === 0) &&
        value.counts?.total === total && value.counts.committed === committed &&
        value.counts.pending === pending && value.counts.failed === failed) {
      return outcome(pending ? 'pending' : committed === total ? 'committed' : committed ? 'partial' : 'failed', details);
    }
  }
  return outcome('unknown', details);
}

export function createAuthoring(brain) {
  const previews = new Map();
  let writing = false;

  async function preview(body) {
    if (!fields(body, 'sourceId', 'pages') || !validSource(body.sourceId) ||
        !Array.isArray(body.pages) || body.pages.length < 1 || body.pages.length > 10 ||
        !body.pages.every(page => fields(page, 'slug', 'content') && validSlug(page.slug) && markdown(page.content)) ||
        new Set(body.pages.map(page => page.slug)).size !== body.pages.length ||
        body.pages.reduce((bytes, page) => bytes + Buffer.byteLength(page.content), 0) > 256 * 1024) {
      return invalid('Provide 1–10 distinct slugs with complete Markdown, up to 256 KiB combined.');
    }
    if (!(await brain.tools()).has('put_pages')) return unavailable('GBrain does not advertise put_pages.');
    const now = Date.now();
    for (const [id, entry] of previews) if (entry.expires <= now) previews.delete(id);
    if (previews.size >= 16) return unavailable('Too many open batch previews. Wait for a preview to expire.');
    const previewId = randomUUID();
    const pages = body.pages.map(({ slug, content }) => ({ slug, content }));
    previews.set(previewId, { sourceId: body.sourceId, pages, expires: now + 5 * 60_000 });
    return outcome('preview', { previewId, sourceId: body.sourceId, pages });
  }

  async function mutate(action, body, signal) {
    if (action === 'batchPreview') return preview(body).catch(() => unavailable('The GBrain tool catalog is unavailable.'));
    if (writing) return outcome('busy', { message: 'Another authoring or review write is in progress.' });
    writing = true;
    try {
      return await submit(action, body, signal);
    } finally {
      writing = false;
    }
  }

  async function submit(action, body, signal) {
    if (action === 'batchCommit') {
      if (!fields(body, 'previewId') || !uuid(body.previewId)) return invalid('An exact batch preview is required.');
      const entry = previews.get(body.previewId);
      if (!entry || entry.expires <= Date.now()) return invalid('This preview expired or was already submitted.');
      // With no expected_revision, GBrain's revision check requires an absent page.
      return send('put_pages', { request_id: body.previewId, source_id: entry.sourceId,
        pages: entry.pages, refuse_lowering: true, wait_ms: 5000 },
      value => batchOutcome(value, body.previewId, entry.sourceId, entry.pages.length), signal,
      () => previews.delete(body.previewId));
    }
    if (action === 'keep' || action === 'undo') {
      if (!fields(body, 'id', ...(action === 'undo' ? ['confirmed'] : [])) || !reviewId(body.id) ||
          (action === 'undo' && body.confirmed !== true)) return invalid('Choose one review item and explicitly confirm undo.');
      return send(`learned_${action}`, { ids: body.id }, value => {
        if (value?.state === 'unavailable') return value;
        const result = value?.results?.[0];
        return outcome(value?.action === action && Array.isArray(value.results) && value.results.length === 1 && result?.id === body.id &&
          typeof result.status === 'string' ? result.status : failure(value) ? 'refused' : 'unknown', { receipt: value });
      }, signal);
    }
    if (action === 'receipt') {
      if (!fields(body, 'requestId', 'sourceId', 'total') || !uuid(body.requestId)) return invalid('An exact receipt ID is required.');
      if (body.total === undefined && body.sourceId === undefined) {
        return send('get_write_request', { request_id: body.requestId }, value => writeOutcome(value, body.requestId), signal);
      }
      if (!validSource(body.sourceId) || !Number.isInteger(body.total) || body.total < 1 || body.total > 10) {
        return invalid('An exact batch receipt identity is required.');
      }
      return send('put_pages', { request_id: body.requestId, source_id: body.sourceId, wait_ms: 0 },
        value => batchOutcome(value, body.requestId, body.sourceId, body.total), signal);
    }

    if (!['capture', 'create', 'replace', 'append'].includes(action)) return invalid('Unsupported authoring action.');
    const replace = action === 'replace', append = action === 'append', capture = action === 'capture';
    const extra = replace ? ['revision'] : append ? ['revision', 'tailHash'] : [];
    if (!fields(body, 'sourceId', 'content', 'requestId', ...(!capture ? ['slug'] : []), ...extra) ||
        !validSource(body.sourceId) || (!capture && !validSlug(body.slug)) || !uuid(body.requestId) ||
        !(capture || append ? text(body.content, 32 * 1024) : markdown(body.content)) ||
        ((replace || append) && !uuid(body.revision)) || (append && !hex(body.tailHash)) ||
        (replace && protectedFence.test(body.content))) return invalid('Provide valid content, source, and edit preconditions.');

    if (replace || append) {
      const baseline = await pageBaseline(brain, { slug: body.slug, sourceId: body.sourceId, mode: action }, signal);
      if (baseline.state !== 'ready' || baseline.value.revision !== body.revision ||
          (append && baseline.value.tailHash !== body.tailHash)) {
        return outcome('conflict', { message: baseline.message ?? 'The page changed. Reload the authoring baseline.' });
      }
    }
    const args = { source_id: body.sourceId, request_id: body.requestId, ...(capture ? {} : { slug: body.slug }) };
    if (append) Object.assign(args, { text: body.content, expected_tail_sha256: body.tailHash });
    else args.content = body.content;
    if (replace || append) Object.assign(args, { expected_revision: body.revision, refuse_lowering: true });
    if (!capture) Object.assign(args, { refuse_lowering: true, wait_ms: 5000 });
    return send(capture ? 'capture' : append ? 'append_page' : 'put_page', args,
      value => writeOutcome(value, body.requestId), signal);
  }

  async function send(name, args, decode, signal, beforeSend) {
    let advertised;
    try { advertised = await brain.tools({ signal }); }
    catch { return unavailable('The GBrain tool catalog is unavailable.'); }
    if (!advertised.has(name)) return unavailable(`GBrain does not advertise ${name}.`);
    if (signal?.aborted) return unavailable('The request ended before submission.');
    beforeSend?.();
    try {
      // Once submitted, a disconnected browser must not cause Atlas to replay the mutation.
      return decode(await invoke(brain, name, args, { advertised }));
    } catch {
      return outcome('unknown', { requestId: args.request_id, sourceId: args.source_id,
        message: 'GBrain did not return a verifiable outcome. Check the receipt before submitting again.' });
    }
  }

  return { mutate };
}
