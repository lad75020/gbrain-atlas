import type { ConnectionRemoval } from './models';

export function connectionRemovalLabel(edge: ConnectionRemoval) {
  return `${edge.from.source_id}/${edge.from.slug} → ${edge.to.source_id}/${edge.to.slug} · type ${edge.type} · provenance ${edge.source}`;
}

export async function removeConnection(edge: ConnectionRemoval, request = fetch) {
  const unverified = {
    removed: false, refresh: true,
    message: 'Atlas could not confirm the removal. Check the refreshed connections before trying again.',
  };
  try {
    const response = await request('/api/page/connections', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ edge, confirmed: true }), signal: AbortSignal.timeout(45_000),
    });
    const result = await response.json();
    if (response.ok && result.state === 'removed') {
      return { removed: true, refresh: true, message: 'Connection removed and verified.' };
    }
    if (!response.ok && (result.state === 'blocked' || response.status === 403)) {
      return { removed: false, refresh: response.status === 409,
        message: result.message || result.error || 'Connection removal is unavailable.' };
    }
  } catch {
    // The response can be lost after the write. Reload before allowing a retry.
  }
  return unverified;
}
