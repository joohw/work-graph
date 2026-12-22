import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Fault } from '../../engine';
import { FileStateStore } from '../stateStore';

test('FileStateStore persists committed state across reopen while leases are in-memory', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'work-graph-state-store-'));
  const file = path.join(dir, 'state.json');
  try {
    const first = await FileStateStore.open(file);
    const lease = await first.lease({ scope: 'graph', namespace: 'orders', keys: ['cursor'] });
    const committed = await first.commit(lease.id, [{ op: 'set', key: 'cursor', value: { offset: 42 } }]);
    assert.equal(committed.revision, 1);
    assert.equal(await first.revision('graph', 'orders'), 1);

    const second = await FileStateStore.open(file);
    assert.equal(await second.revision('graph', 'orders'), 1);
    const snapshot = await second.snapshot('graph', 'orders');
    assert.deepEqual(snapshot.entries.cursor?.value, { offset: 42 });

    // Leases are intentionally not persisted.
    await assert.rejects(second.read(lease.id), (err: unknown) => err instanceof Fault && err.code === 'state.lease_invalid');

    const nextLease = await second.lease({ scope: 'graph', namespace: 'orders', keys: ['cursor'] });
    const read = await second.read(nextLease.id, ['cursor']);
    assert.deepEqual(read.cursor?.value, { offset: 42 });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('FileStateStore serializes concurrent commits without losing updates', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'work-graph-state-store-'));
  const file = path.join(dir, 'state.json');
  try {
    const store = await FileStateStore.open(file);
    const a = await store.lease({ scope: 'graph', namespace: 'orders' });
    const b = await store.lease({ scope: 'graph', namespace: 'orders' });
    const [ra, rb] = await Promise.all([
      store.commit(a.id, [{ op: 'set', key: 'a', value: 1 }]),
      store.commit(b.id, [{ op: 'set', key: 'b', value: 2 }]),
    ]);
    assert.deepEqual([ra.revision, rb.revision].sort((x, y) => x - y), [1, 2]);

    const reopened = await FileStateStore.open(file);
    const snapshot = await reopened.snapshot('graph', 'orders');
    assert.equal(snapshot.revision, 2);
    assert.equal(snapshot.entries.a?.value, 1);
    assert.equal(snapshot.entries.b?.value, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
