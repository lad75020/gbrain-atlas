import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { performance } from 'node:perf_hooks';
import { atlasPerformance } from './performance.mjs';

export const defaultMcpUrl = 'http://127.0.0.1:4320/mcp';
export const configuredMcpUrl = () => process.env.GBRAIN_MCP_URL || defaultMcpUrl;
export const gbrainCli = '/Users/laurent/.bun/bin/gbrain';
export const gbrainPath = '/Users/laurent/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';

export function nativeTransport() {
  return new StdioClientTransport({
    command: gbrainCli,
    args: ['serve'],
    cwd: '/Users/laurent',
    env: { HOME: '/Users/laurent', PATH: gbrainPath, GBRAIN_SWEEP: '0', GBRAIN_SERVE_SYNC_IPC: '0' },
    stderr: 'ignore',
  });
}

const stdioReads = new Set([
  'get_stats', 'list_pages', 'get_page', 'get_links', 'get_backlinks', 'search', 'search_exact', 'query', 'rank_entities',
  'get_brain_identity', 'get_health', 'get_status_snapshot', 'run_doctor',
  'get_job_stats', 'list_jobs', 'quarantine_list', 'get_timeline', 'extraction_pending', 'find_conflicts', 'find_contradictions',
  'find_orphans', 'find_pages',
]);

function incompleteResponse(result, allowBodyOmission = false, name) {
  const structured = result.structuredContent;
  const conflictBody = name === 'find_conflicts' && structured?.protocol_version === 1 &&
    typeof structured.found === 'boolean' && Array.isArray(structured.conflicts);
  // A direct conflict result carries a domain scan flag. Envelope truncation
  // still means the reply itself is incomplete.
  return [result, result._meta, ...(result.content ?? []).map(item => item._meta),
    ...(allowBodyOmission && (structured?.result ?? structured)?.body === 'none' ? [] : [structured]),
  ].some(value => (value?.truncated === true && !(conflictBody && value === structured)) || value?.has_more === true);
}

function decode(result, native, name, strict) {
  if (result.isError) throw new Error(result.content?.map((item) => item.text).join('\n') || 'GBrain returned an error');
  const structured = result.structuredContent;
  const blocks = result.content?.filter(item => item.type === 'text') ?? [];
  const notices = result._meta?.gbrain_notices ?? structured?.gbrain_notices ?? [];
  const listing = ['list_pages', 'list_jobs', 'get_versions', 'get_links', 'get_backlinks'].includes(name);
  const linkListing = name === 'get_links' || name === 'get_backlinks';
  if (strict && ['find_orphans', 'find_pages', 'get_links', 'get_backlinks', 'list_pages', 'get_page', 'get_active_schema_pack'].includes(name) &&
      (result._meta?.degraded || structured?.degraded || notices.some(notice => notice.kind !== 'info') ||
        blocks.slice(1).some(block => /^\[gbrain degraded[:\]]/.test(block.text)))) {
    throw new Error('Degraded GBrain response');
  }
  if (name === 'search_exact') {
    const [json, ...trail] = (blocks[0]?.text ?? '').split(/\r?\n(?=\[gbrain degraded:)/);
    const scan = structured?.result ?? structured ?? JSON.parse(json);
    const diagnostics = [...trail, ...blocks.slice(1).map(block => block.text)].filter(text => text.trim());
    const expectedDeadline = scan?.complete === false && Number.isSafeInteger(scan.resume_after) &&
      Array.isArray(scan.incomplete_reasons) && scan.incomplete_reasons.includes('deadline');
    const unexpected = reason => !(expectedDeadline && reason === 'scan_deadline');
    const degradedReasons = result._meta?.degraded?.reasons ?? [];
    return {
      scan,
      degraded: incompleteResponse(result) || diagnostics.some(text => unexpected(/^\[gbrain degraded: ([\w-]+)\]/.exec(text)?.[1])) ||
        notices.some(notice => notice.kind !== 'info' && unexpected(notice.code)) ||
        (Array.isArray(degradedReasons) && degradedReasons.some(unexpected)),
    };
  }
  if (name === 'query' || name === 'search') {
    // Ranked rows are the first JSON block. Keep diagnostics for coverage decisions.
    const rows = structured?.result ?? structured ?? JSON.parse(blocks[0]?.text);
    if (!Array.isArray(rows)) throw new Error('Invalid GBrain ranked response');
    if (name === 'search') return rows;
    return { rows, diagnostics: blocks.slice(1).map(block => block.text), notices };
  }
  const truncatedNotice = listing && notices.some(notice => notice.code === 'listing_truncated');
  const truncatedText = blocks.length === 2 &&
    /^\[(?:gbrain notice listing_truncated|truncated) kind=info\]\r?\n/.test(blocks[1].text);
  if (truncatedNotice || (linkListing && truncatedText)) {
    if (!structured && !truncatedText) throw new Error('Invalid GBrain listing notice');
    const rows = structured?.result ?? structured ?? JSON.parse(blocks[0]?.text);
    if (!Array.isArray(rows)) throw new Error('Invalid GBrain listing');
    Object.defineProperty(rows, 'notices', { value: truncatedNotice ? notices : [...notices, { code: 'listing_truncated', kind: 'info' }] });
    return rows;
  }
  if (linkListing && strict && blocks.length > 1) throw new Error('Unexpected GBrain link listing diagnostic');
  if (structured != null) return structured.result ?? structured;
  if (name === 'rank_entities' && blocks.length > 1 &&
      blocks.slice(1).every(block => /^\[gbrain degraded: link_coverage_behind\]/.test(block.text))) {
    const ranked = JSON.parse(blocks[0].text);
    if (ranked?.coverage?.state !== 'behind') throw new Error('Ranked hub coverage does not match the diagnostic');
    return ranked;
  }
  const text = native ? blocks?.[0]?.text : blocks?.map(item => item.text).join('\n');
  if (!text) throw new Error('GBrain returned an empty response');
  try { return JSON.parse(text); } catch { return text; }
}

function httpTransport(url, trustedMcpUrl) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') {
    throw new Error('GBRAIN_MCP_URL must be an HTTP(S) URL');
  }
  const options = endpoint.href === defaultMcpUrl || url === trustedMcpUrl
    ? { requestInit: { redirect: 'error' } } : undefined;
  return new StreamableHTTPClientTransport(endpoint, options);
}

export function createGBrainClient({ url, trustedMcpUrl, stdio, connectionRemoval = false } = {}) {
  let connection;
  const connected = () => connection ??= connect().catch(error => { connection = undefined; throw error; });
  async function connect() {
    const client = new Client({ name: 'gbrain-atlas', version: '1.0.0' });
    const transport = stdio ? stdio() : httpTransport(url ?? configuredMcpUrl(), trustedMcpUrl);
    try {
      await client.connect(transport, { timeout: 10000 });
      return client;
    } catch (error) {
      await transport.close().catch(() => {});
      throw error;
    }
  }

  function lostSession(client, error) {
    return error.code === ErrorCode.ConnectionClosed ||
      (error instanceof StreamableHTTPError && error.code === 404 && client.transport?.sessionId);
  }
  async function releaseConnection(pending, client) {
    if (connection !== pending) return;
    connection = undefined;
    await client.close().catch(() => {});
  }

  return {
    async tools({ signal } = {}) {
      signal?.throwIfAborted();
      const pending = connected();
      const client = await pending;
      const names = new Set();
      const prefix = stdio ? '' : 'gbrain_';
      let cursor;
      try {
        for (let pageNumber = 0; pageNumber < 32; pageNumber++) {
          const page = await client.listTools(cursor ? { cursor } : {}, { timeout: 5000, signal });
          for (const tool of page.tools) {
            if (tool.name.startsWith(prefix)) names.add(tool.name.slice(prefix.length));
          }
          cursor = page.nextCursor;
          if (!cursor) return names;
        }
      } catch (error) {
        if (lostSession(client, error)) await releaseConnection(pending, client);
        throw error;
      }
      throw new Error('Unexpected GBrain tool catalog size');
    },
    async call(name, args = {}, { signal, strict = false, toolEnvelope = false, allowBodyOmission = false, rejectIncomplete = Boolean(signal), timeout = 45000 } = {}) {
      if (stdio && !stdioReads.has(name) && !(connectionRemoval && ['whoami', 'remove_link'].includes(name))) throw new Error('Tool unavailable over Atlas stdio');
      const timing = atlasPerformance.mcp(stdio ? 'stdio' : 'http', name);
      let phase = 'connect', started = performance.now();
      let connectMs = 0, rpcMs = 0, decodeMs = 0, outcome = 'error';
      try {
        signal?.throwIfAborted();
        const pending = connected();
        const client = await pending;
        connectMs = performance.now() - started;
        phase = 'rpc';
        started = performance.now();
        signal?.throwIfAborted();
        let result;
        try {
          result = await client.callTool({ name: stdio ? name : `gbrain_${name}`, arguments: args }, undefined, { timeout, signal });
        } catch (error) {
          if (lostSession(client, error)) {
            outcome = 'session_lost';
            await releaseConnection(pending, client);
          }
          throw error;
        }
        rpcMs = performance.now() - started;
        phase = 'decode';
        started = performance.now();
        if ((rejectIncomplete || strict) && incompleteResponse(result, allowBodyOmission, name)) {
          outcome = 'incomplete';
          if (strict) throw Object.assign(new Error('Incomplete GBrain response'), { code: 'ATLAS_INCOMPLETE_READ' });
          return null;
        }
        let value;
        if (toolEnvelope) {
          // GBrain returns typed refusals (including admitted write_pending) as JSON in the first block.
          const first = result.content?.find(block => block.type === 'text');
          value = result.isError
            ? JSON.parse(first?.text) : result.structuredContent?.result ?? result.structuredContent ?? JSON.parse(first?.text);
          if (result.isError && !value?.error && !value?.code) throw new Error('Invalid GBrain error envelope');
        } else value = decode(result, Boolean(stdio), name, strict);
        outcome = 'ok';
        return value;
      } catch (error) {
        if (signal?.reason?.name === 'TimeoutError' || error.name === 'TimeoutError' || error.code === ErrorCode.RequestTimeout) outcome = 'timeout';
        else if (signal?.aborted || error.name === 'AbortError') outcome = 'aborted';
        throw error;
      } finally {
        const elapsed = performance.now() - started;
        if (phase === 'connect') connectMs = elapsed;
        if (phase === 'rpc') rpcMs = elapsed;
        if (phase === 'decode') decodeMs = elapsed;
        timing.finish({ outcome, connectMs, rpcMs, decodeMs, deadlineMs: timeout });
      }
    },
    async close() {
      const pending = connection;
      if (pending) {
        const client = await pending.catch(() => undefined);
        if (connection === pending) connection = undefined;
        await client?.close();
      }
    },
  };
}

export const { call, close } = createGBrainClient();

export function asPage(page) {
  return {
    slug: page.slug, sourceId: page.source_id || 'brain', title: page.title || page.slug,
    type: page.type || 'page', createdAt: page.created_at || null, updatedAt: page.updated_at || null,
    tags: page.tags || [], content: page.compiled_truth || '', timeline: page.timeline || '',
  };
}

export function asLink(link) {
  return {
    from: link.from_slug, to: link.to_slug, type: link.link_type || 'related',
    source: link.link_source || '',
  };
}

export async function mapLimited(items, limit, fn) {
  let cursor = 0;
  const result = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      result[index] = await fn(items[index]);
    }
  }));
  return result;
}
