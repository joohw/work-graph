import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Fault,
  FlowChannel,
  MemoryArtifactStore,
  artifactRef,
  flowOf,
  isArtifact,
  type ChannelStats,
  type Flow,
} from '../index';

function codeOf(err: unknown): string | undefined {
  return err instanceof Fault ? err.code : undefined;
}

test('flows validate metadata and artifact references', async () => {
  const flow = flowOf(3, { traceId: 'tr-1', eventId: 'e-1', ts: 10, partitionKey: 'p1', schemaVersion: 2 });
  assert.deepEqual(flow, {
    value: 3,
    meta: { traceId: 'tr-1', eventId: 'e-1', ts: 10, partitionKey: 'p1', schemaVersion: 2 },
  });
  assert.throws(() => flowOf(1, { traceId: '' }), (err: unknown) => codeOf(err) === 'flow.invalid');
  assert.throws(() => flowOf(undefined as never, { traceId: 'tr' }), (err: unknown) => codeOf(err) === 'flow.invalid');
  assert.throws(() => flowOf(1, { traceId: 'tr', ts: Number.NaN }), (err: unknown) => codeOf(err) === 'flow.invalid');
  assert.throws(() => flowOf(1, { traceId: 'tr', schemaVersion: -1 }), (err: unknown) => codeOf(err) === 'flow.invalid');
  assert.throws(() => artifactRef(''), (err: unknown) => codeOf(err) === 'flow.invalid');
  assert.throws(() => artifactRef('artifact://x', { bytes: -1 }), (err: unknown) => codeOf(err) === 'flow.invalid');

  const ref = artifactRef('artifact://local/a', { type: 'matrix', bytes: 10, summary: '2×5' });
  assert.ok(isArtifact(ref));
  const artifactFlow = flowOf(ref, { traceId: 'tr-2' });
  assert.equal(artifactFlow.value, ref);
});

test('a channel preserves FIFO order and reports stats and changes', async () => {
  let now = 0;
  const changes: ChannelStats[] = [];
  const channel = new FlowChannel<number>({ capacity: 2, now: () => ++now, onChange: (stats) => changes.push(stats) });
  assert.equal(await channel.push(flowOf(1, { traceId: 't', eventId: 'e1', ts: 10 })), true);
  assert.equal(await channel.push(flowOf(2, { traceId: 't', eventId: 'e2', ts: 20 })), true);

  let stats = channel.stats();
  assert.equal(stats.size, 2);
  assert.equal(stats.peakSize, 2);
  assert.equal(stats.enqueued, 2);
  assert.equal(stats.lastEventId, 'e2');
  assert.equal(stats.lastTimestamp, 20);
  assert.ok(changes.length > 0);

  assert.equal((await channel.pull())?.value, 1);
  assert.equal((await channel.pull())?.value, 2);
  stats = channel.stats();
  assert.equal(stats.size, 0);
  assert.equal(stats.dequeued, 2);
  assert.equal(channel.size, 0);
});

test('block overflow waits until a consumer pulls, then resumes in order', async () => {
  const channel = new FlowChannel<number>({ capacity: 1, overflow: 'block' });
  await channel.push(flowOf(1, { traceId: 't' }));

  let settled = false;
  const pending = channel.push(flowOf(2, { traceId: 't' })).then((accepted) => {
    settled = true;
    return accepted;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(channel.stats().waitingToPush, 1);
  assert.equal(channel.stats().enqueued, 1);

  assert.equal((await channel.pull())?.value, 1);
  assert.equal(await pending, true);
  assert.equal(settled, true);
  assert.equal(channel.stats().peakSize, 1);
  assert.equal(channel.stats().enqueued, 2);

  channel.close();
  assert.equal((await channel.pull())?.value, 2);
  assert.equal(await channel.pull(), undefined);
  await assert.rejects(channel.push(flowOf(3, { traceId: 't' })), (err: unknown) => codeOf(err) === 'flow.closed');
});

test('drop drops incoming flows when full, and fail throws flow.full', async () => {
  const drop = new FlowChannel<number>({ capacity: 1, overflow: 'drop' });
  assert.equal(await drop.push(flowOf(1, { traceId: 't' })), true);
  assert.equal(await drop.push(flowOf(2, { traceId: 't' })), false);
  assert.equal(drop.stats().dropped, 1);
  assert.equal(drop.stats().enqueued, 1);
  assert.equal((await drop.pull())?.value, 1);

  const fail = new FlowChannel<number>({ capacity: 1, overflow: 'fail' });
  await fail.push(flowOf(1, { traceId: 't' }));
  await assert.rejects(fail.push(flowOf(2, { traceId: 't' })), (err: unknown) => codeOf(err) === 'flow.full');
  assert.throws(() => fail.tryPush(flowOf(2, { traceId: 't' })), (err: unknown) => codeOf(err) === 'flow.full');
  assert.equal(fail.stats().dropped, 0);
  assert.equal(fail.stats().enqueued, 1);
});

test('pull waits for a flow and resolves undefined when closed', async () => {
  const channel = new FlowChannel<string>({ capacity: 2 });
  const waiting = channel.pull();
  const other = channel.pull();
  await channel.push(flowOf('a', { traceId: 't' }));
  assert.equal((await waiting)?.value, 'a');
  channel.close();
  assert.equal(await other, undefined);
});

test('drain empties buffered flows and close keeps the buffered ones pullable', async () => {
  const channel = new FlowChannel<number>({ capacity: 3 });
  await channel.push(flowOf(1, { traceId: 't' }));
  await channel.push(flowOf(2, { traceId: 't' }));
  channel.close();
  await assert.rejects(channel.push(flowOf(3, { traceId: 't' })), (err: unknown) => codeOf(err) === 'flow.closed');

  const drained = channel.drain();
  assert.deepEqual(drained.map((f) => f.value), [1, 2]);
  assert.equal(channel.stats().size, 0);
  assert.equal(channel.stats().dequeued, 2);
  assert.equal(await channel.pull(), undefined);
  channel.close(); // idempotent
});

test('invalid channel options and flows are refused', () => {
  assert.throws(() => new FlowChannel({ capacity: 0 }), (err: unknown) => codeOf(err) === 'flow.invalid');
  assert.throws(() => new FlowChannel({ overflow: 'other' as never }), (err: unknown) => codeOf(err) === 'flow.invalid');
  const channel = new FlowChannel();
  assert.throws(() => channel.tryPush({ value: 1, meta: { traceId: '' } }), (err: unknown) => codeOf(err) === 'flow.invalid');
});

test('the memory artifact store keeps bytes under artifact references', async () => {
  const store = new MemoryArtifactStore();
  const ref = await store.put('hello', { type: 'text', mediaType: 'text/plain', summary: 'greeting' });
  assert.equal(ref.kind, 'artifact');
  assert.match(ref.ref, /^artifact:\/\/local\/art-/);
  assert.equal(ref.bytes, 5);
  assert.equal(ref.type, 'text');
  assert.ok(isArtifact(ref));

  const bytes = await store.get(ref);
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(bytes), 'hello');
  // Reads return copies so callers cannot mutate stored bytes.
  bytes[0] = 0;
  assert.equal(new TextDecoder().decode(await store.get(ref.ref)), 'hello');

  const artifactFlow: Flow = flowOf(ref, { traceId: 't', eventId: 'e' });
  assert.ok(isArtifact(artifactFlow.value));
  await store.delete(ref);
  assert.equal(await store.get(ref), undefined);
});
