import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Fault, LocalStateStore, type StateValue } from '../index';

function codeOf(err: unknown): string | undefined {
  return err instanceof Fault ? err.code : undefined;
}

test('leases scope keys and commits bump key and namespace versions', async () => {
  const store = new LocalStateStore({ now: () => 1000 });
  const lease = await store.lease({ scope: 'graph', namespace: 'orders', keys: ['cursor', 'count'], ttlMs: 500 });
  assert.match(lease.id, /^lease-/);
  assert.deepEqual(lease.keys, ['cursor', 'count']);
  assert.equal(lease.expiresAt, 1500);
  assert.equal(await store.revision('graph', 'orders'), 0);

  const empty = await store.read(lease.id);
  assert.deepEqual(empty, { cursor: undefined, count: undefined });

  const first = await store.commit(lease.id, [
    { op: 'set', key: 'cursor', value: 'a' },
    { op: 'set', key: 'count', value: 1 },
  ]);
  assert.equal(first.revision, 1);
  assert.equal(await store.revision('graph', 'orders'), 1);

  const read = await store.read(lease.id, ['cursor']);
  assert.equal(read.cursor?.value, 'a');
  assert.equal(read.cursor?.version, 1);
  assert.equal(read.count, undefined);

  const snapshot = await store.snapshot('graph', 'orders');
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.entries.cursor?.value, 'a');
  assert.equal(snapshot.entries.count?.value, 1);

  // Returned entries are copies; mutating them does not change the store.
  (read.cursor as { value: StateValue }).value = 'changed';
  assert.equal((await store.read(lease.id, ['cursor'])).cursor?.value, 'a');
});

test('a conflicting operation rolls back the whole commit', async () => {
  const store = new LocalStateStore();
  const lease = await store.lease({ scope: 'run', namespace: 'r1' });
  await store.commit(lease.id, [{ op: 'set', key: 'a', value: 1 }]);

  await assert.rejects(
    store.commit(lease.id, [
      { op: 'set', key: 'b', value: 2 },
      { op: 'set', key: 'a', value: 3, ifVersion: 0 },
    ]),
    (err: unknown) => codeOf(err) === 'state.conflict',
  );
  const snapshot = await store.snapshot('run', 'r1');
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.entries.a?.value, 1);
  assert.equal(snapshot.entries.b, undefined);
});

test('compareAndSet compares values and delete respects version guards', async () => {
  const store = new LocalStateStore();
  const lease = await store.lease({ scope: 'node', namespace: 'graph1/parse', keys: ['a'] });
  await store.commit(lease.id, [{ op: 'compareAndSet', key: 'a', expect: undefined, value: 1 }]);
  assert.equal((await store.read(lease.id, ['a'])).a?.value, 1);

  await assert.rejects(
    store.commit(lease.id, [{ op: 'compareAndSet', key: 'a', expect: 0, value: 2 }]),
    (err: unknown) => codeOf(err) === 'state.conflict',
  );
  const second = await store.commit(lease.id, [{ op: 'compareAndSet', key: 'a', expect: 1, value: { nested: [1, 2] } }]);
  assert.equal(second.revision, 2);
  assert.deepEqual((await store.read(lease.id, ['a'])).a?.value, { nested: [1, 2] });
  assert.equal((await store.read(lease.id, ['a'])).a?.version, 2);

  await assert.rejects(
    store.commit(lease.id, [{ op: 'delete', key: 'a', ifVersion: 1 }]),
    (err: unknown) => codeOf(err) === 'state.conflict',
  );
  await store.commit(lease.id, [{ op: 'delete', key: 'a', ifVersion: 2 }]);
  assert.equal((await store.read(lease.id, ['a'])).a, undefined);
  assert.equal((await store.snapshot('node', 'graph1/parse')).revision, 3);
});

test('leases reject keys outside their scope and expire after their ttl', async () => {
  let now = 1000;
  const store = new LocalStateStore({ now: () => now });
  const lease = await store.lease({ scope: 'graph', namespace: 'orders', keys: ['cursor'], ttlMs: 100 });

  await assert.rejects(
    store.commit(lease.id, [{ op: 'set', key: 'other', value: 1 }]),
    (err: unknown) => codeOf(err) === 'state.lease_scope',
  );
  await assert.rejects(
    store.read(lease.id, ['other']),
    (err: unknown) => codeOf(err) === 'state.lease_scope',
  );

  now = 1100;
  const renewed = await store.renew(lease.id, 50);
  assert.equal(renewed.expiresAt, 1150);
  await store.commit(lease.id, [{ op: 'set', key: 'cursor', value: 'ok' }]);

  now = 1151;
  await assert.rejects(
    store.read(lease.id),
    (err: unknown) => codeOf(err) === 'state.lease_expired',
  );
  await assert.rejects(
    store.read(lease.id),
    (err: unknown) => codeOf(err) === 'state.lease_invalid',
  );
});

test('revoking a lease invalidates it, and invalid inputs are refused', async () => {
  const store = new LocalStateStore();
  const lease = await store.lease({ scope: 'run', namespace: 'r1' });
  await store.revoke(lease.id);
  await assert.rejects(store.read(lease.id), (err: unknown) => codeOf(err) === 'state.lease_invalid');

  await assert.rejects(store.lease({ scope: 'other' as never, namespace: 'x' }), (err: unknown) => codeOf(err) === 'state.invalid');
  await assert.rejects(store.lease({ scope: 'run', namespace: '' }), (err: unknown) => codeOf(err) === 'state.invalid');
  await assert.rejects(store.lease({ scope: 'run', namespace: 'x', ttlMs: 0 }), (err: unknown) => codeOf(err) === 'state.invalid');

  const good = await store.lease({ scope: 'run', namespace: 'r2' });
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, undefined, () => 1, new Date()]) {
    await assert.rejects(
      store.commit(good.id, [{ op: 'set', key: 'v', value: bad as never }]),
      (err: unknown) => codeOf(err) === 'state.invalid',
    );
  }
  assert.equal((await store.snapshot('run', 'r2')).revision, 0);
});

test('persistence receives a dump only after validation and rolls back on failure', async () => {
  const saved: unknown[] = [];
  let fail = false;
  const store = new LocalStateStore({
    persist: (dump) => {
      if (fail) throw new Error('disk full');
      saved.push(structuredClone(dump));
    },
  });
  const lease = await store.lease({ scope: 'graph', namespace: 'orders' });
  await store.commit(lease.id, [{ op: 'set', key: 'cursor', value: 'a' }]);
  assert.equal(saved.length, 1);

  fail = true;
  await assert.rejects(store.commit(lease.id, [{ op: 'set', key: 'cursor', value: 'b' }]), /disk full/);
  assert.equal((await store.read(lease.id, ['cursor'])).cursor?.value, 'a');
  assert.equal(await store.revision('graph', 'orders'), 1);
});
