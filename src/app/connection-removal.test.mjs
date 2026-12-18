import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionRemovalLabel, removeConnection } from './connection-removal.ts';

const edge = {
  from: { slug: 'fixture/deeper', source_id: 'brain' },
  to: { slug: 'fixture/intermediate', source_id: 'brain' },
  type: 'mentions', source: 'manual',
};

test('the confirmation identifies the ordered hop and the write sends the exact same edge', async () => {
  assert.equal(connectionRemovalLabel(edge), 'brain/fixture/deeper → brain/fixture/intermediate · type mentions · provenance manual');
  const outcome = await removeConnection(edge, async (path, request) => {
    assert.equal(path, '/api/page/connections');
    assert.equal(request.method, 'DELETE');
    assert.deepEqual(JSON.parse(request.body), { confirmed: true, edge });
    return Response.json({ state: 'removed' });
  });
  assert.deepEqual(outcome, { removed: true, refresh: true, message: 'Connection removed and verified.' });
});

test('stale and uncertain writes request a refresh without reporting success', async () => {
  for (const response of [
    () => Response.json({ state: 'blocked', message: 'Changed' }, { status: 409 }),
    () => Response.json({ state: 'unverified' }, { status: 502 }),
    () => Response.json({}),
    () => { throw Error('Network failed'); },
  ]) {
    const result = await removeConnection(edge, response);
    assert.equal(result.removed, false);
    assert.equal(result.refresh, true);
  }
  assert.deepEqual(await removeConnection(edge, () => Response.json({ error: 'Local only' }, { status: 403 })),
    { removed: false, refresh: false, message: 'Local only' });
});
