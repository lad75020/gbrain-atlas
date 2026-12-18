import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { identity, readEdgeRows, readExactPage, validRemoval } from './connections.mjs';
import { createGBrainClient, gbrainPath } from './gbrain.mjs';

const result = (status, state, message) => ({ status, body: { state, message } });
const stale = () => result(409, 'blocked', 'Atlas could not verify the full connection group in the write source. Reload Connections before trying again.');
const noBinding = () => result(503, 'blocked', 'Atlas could not establish an authoritative write source for connection removal.');
const canWrite = who => Array.isArray(who?.scopes) && who.scopes.some(scope => scope === 'write' || scope === 'admin');
const originKey = row => JSON.stringify([row.origin_source_id, row.origin_slug, row.origin_field]);
const validOrigin = row => row && ['origin_source_id', 'origin_slug', 'origin_field'].every(key =>
  row[key] === null || typeof row[key] === 'string');

export function localConnectionStorage(cli) {
  if (typeof cli !== 'string' || !isAbsolute(cli)) return null;
  const helper = fileURLToPath(new URL('./connection-selector-read.mjs', import.meta.url));
  const execute = promisify(execFile);
  return async (edge, signal) => {
    const child = execute('bun', [helper, cli], {
      env: { ...process.env, PATH: gbrainPath }, signal, timeout: 8000, maxBuffer: 128 * 1024,
    });
    child.child.stdin.on('error', () => {});
    child.child.stdin.end(JSON.stringify(edge));
    return JSON.parse((await child).stdout);
  };
}

export function sourceBoundConnectionClient(cli, source) {
  if (typeof cli !== 'string' || !isAbsolute(cli) || !/^[a-z0-9-]{1,32}$/.test(source)) return null;
  return createGBrainClient({
    connectionRemoval: true,
    stdio: () => new StdioClientTransport({
      command: cli, args: ['serve', '--source-guard'],
      env: { ...process.env, PATH: gbrainPath, GBRAIN_SOURCE: source, GBRAIN_SWEEP: '0', GBRAIN_SERVE_SYNC_IPC: '0' },
      stderr: 'ignore',
    }),
  });
}

async function visibleGroup(call, { from, to, type, source }, signal) {
  const origins = [];
  for await (const { edge, row } of readEdgeRows(call, from, 'outgoing', signal, { status: 'all', link_type: type }, true)) {
    if (identity(edge.to) !== identity(to)) continue;
    if (typeof edge.type !== 'string' || (edge.source !== null && typeof edge.source !== 'string')) {
      throw new Error('Unknown link selectors');
    }
    if (edge.type === type && edge.source === source) {
      if (!validOrigin(row)) throw new Error('Unknown link origin');
      origins.push(originKey(row));
    }
  }
  return origins.sort();
}

export function createConnectionRemover(call, ownerRead, readStored, openSourceClient) {
  let busy = false;
  return async request => {
    const { edge, confirmed } = request ?? {};
    if (confirmed !== true || !validRemoval(edge)) {
      return result(400, 'blocked', 'Confirm a directed, same-source connection with a nonempty link type and provenance.');
    }
    if (!ownerRead || !readStored) return result(503, 'blocked', 'Connection removal requires owner-local stored link verification.');
    if (busy) return result(409, 'blocked', 'A connection removal is already in progress.');
    busy = true;
    const local = (name, args, { signal }) => ownerRead(name, args, signal);
    let attempted = false;
    let client;
    try {
      const signal = AbortSignal.timeout(15_000);
      const who = await call('whoami', {}, { strict: true, signal });
      if (!canWrite(who)) return noBinding();
      let write = call;
      if (who.transport === 'stdio') {
        // The wrapper does not attest its ambient write source. Start our own
        // remote-policy stdio session with an explicit, guarded source pin.
        if (who.access?.bound_by !== 'none' || who.access.member !== null) return noBinding();
        client = openSourceClient?.(edge.from.source_id);
        if (!client) return noBinding();
        write = client.call;
        const pinned = await write('whoami', {}, { strict: true, signal });
        if (pinned?.transport !== 'stdio' || !canWrite(pinned) ||
            pinned.access?.bound_by !== 'none' || pinned.access.member !== null) return noBinding();
      } else if (!['oauth', 'legacy'].includes(who.transport) || who.write_source !== edge.from.source_id) {
        return noBinding();
      }

      const readers = client ? [call, local, write] : [call, local];
      const endpointIds = await Promise.all([edge.from, edge.to].map(async target => {
        const [owner, ...visible] = await Promise.all([local, call, ...(client ? [write] : [])]
          .map(read => readExactPage(read, target, signal, { body: 'none' })));
        // GBrain's body:none projection includes the revision but omits IDs.
        // Compare any IDs a server supplies and pin the stored IDs on readback.
        const ids = new Set([owner, ...visible].filter(page => page.id != null).map(page => String(page.id)));
        if (ids.size > 1 || typeof owner.revision !== 'string' || !owner.revision ||
            !visible.every(page => page.revision === owner.revision && page.type === owner.type)) {
          throw new Error('Page identity mismatch');
        }
        return [...ids][0];
      }));

      const readGroup = async (signal, expectedIds) => {
        const [stored, ...visible] = await Promise.all([
          readStored(edge, signal), ...readers.map(read => visibleGroup(read, edge, signal)),
        ]);
        if (![stored?.from_id, stored?.to_id].every(id => typeof id === 'string' && /^[1-9]\d*$/.test(id)) ||
            [stored.from_id, stored.to_id].some((id, i) => expectedIds[i] !== undefined && id !== expectedIds[i]) ||
            !Array.isArray(stored.rows) || stored.rows.length > 1000 || !stored.rows.every(validOrigin) ||
            typeof stored.ambiguous_transitions !== 'boolean') throw new Error('Incomplete stored selector coverage');
        const origins = JSON.stringify(stored.rows.map(originKey).sort());
        if (!visible.every(group => JSON.stringify(group) === origins)) throw new Error('Incomplete visible selector coverage');
        return stored;
      };
      const before = await readGroup(signal, endpointIds);
      if (!before.rows.length || before.ambiguous_transitions) return stale();

      signal.throwIfAborted();
      attempted = true;
      const reply = await write('remove_link', {
        from: edge.from.slug, to: edge.to.slug, link_type: edge.type, link_source: edge.source,
        request_id: randomUUID(),
      }, { strict: true, signal: AbortSignal.timeout(15_000) }).catch(() => null);
      const remaining = await readGroup(AbortSignal.timeout(12_000), [before.from_id, before.to_id]);
      if (reply?.status === 'ok' && reply.removed === before.rows.length && !remaining.rows.length) {
        return result(200, 'removed', 'Connection removed and verified.');
      }
      if (reply?.status === 'ok' && Array.isArray(reply.derived_from_text) &&
          reply.derived_from_text.some(row => row?.link_type === edge.type && row.link_source === edge.source) &&
          remaining.rows.length) {
        return result(409, 'blocked', 'GBrain kept links derived from the page text. Edit the originating page to remove those connections.');
      }
    } catch {
      if (!attempted) return stale();
    } finally {
      try { await client?.close().catch(() => {}); } finally { busy = false; }
    }
    return result(502, 'unverified', 'Atlas could not confirm the removal. Check the refreshed connections before trying again.');
  };
}
