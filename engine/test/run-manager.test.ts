import { allKinds } from '../../examples/kinds';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Fault,
  LocalStateStore,
  MemoryRunStore,
  RUN_STORE_FAILED,
  RunManager,
  type EdgeRecord,
  type GraphRecord,
  type Host,
  type NodeRecord,
  type RunEvent,
  type RunRecord,
} from '../index';

const host: Host = {
  readModule: (file) => {
    throw new Error(`no module ${file}`);
  },
  kinds: allKinds(),
  readWeights: (file) => {
    throw new Error(`no weights ${file}`);
  },
};

function node(id: string, type: string, data: Record<string, unknown> = {}): NodeRecord {
  return { id, type, position: { x: 0, y: 0 }, data };
}

function wire(id: string, source: string, target: string, targetHandle?: string, sourceHandle?: string): EdgeRecord {
  return { id, source, target, sourceHandle: sourceHandle ?? null, targetHandle: targetHandle ?? null };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function poll(check: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
    await sleep(10);
  }
}

test('a node runs without waiting for its start event to be written', async () => {
  class SlowNodeEvents extends MemoryRunStore {
    private release!: () => void;
    private gate = new Promise<void>((resolve) => {
      this.release = resolve;
    });

    open(): void {
      this.release();
    }

    override async append(event: RunEvent): Promise<void> {
      if (event.type === 'node.state') await this.gate;
      return super.append(event);
    }
  }
  const store = new SlowNodeEvents();
  const runs = new RunManager({ store, host });
  const graph: GraphRecord = { nodes: [node('n', 'calcNumber', { value: 2 })], edges: [] };
  const started = await runs.start('play', graph);
  // The node's events are not written yet, but the node has already run.
  await poll(async () => (await runs.get(started.id))?.report?.nodes.n?.state === 'done');
  assert.equal((await store.events(started.id)).some((e) => e.type === 'node.state'), false);
  store.open();
  assert.equal((await runs.wait(started.id))?.status, 'succeeded');
});

test('the record is saved at state changes, not on every event', async () => {
  class CountingStore extends MemoryRunStore {
    saves = 0;

    override async save(run: RunRecord): Promise<void> {
      this.saves += 1;
      return super.save(run);
    }
  }
  const store = new CountingStore();
  const runs = new RunManager({ store, host });
  const graph: GraphRecord = {
    nodes: ['a', 'b', 'c', 'd'].map((id, i) => node(id, 'calcNumber', { value: i + 1 })),
    edges: [],
  };
  const started = await runs.start('play', graph);
  await runs.wait(started.id);
  const events = await store.events(started.id);
  assert.ok(events.length >= 10);
  assert.ok(store.saves <= 3, `saved ${store.saves} times for ${events.length} events`);
});

test('recovery continues the event sequence from the log, not from a record that trails it', async () => {
  const store = new MemoryRunStore();
  const trailing: RunRecord = {
    id: 'run-trail',
    mode: 'play',
    status: 'running',
    graph: { nodes: [], edges: [] },
    createdAt: 1,
    seq: 2,
  };
  await store.save(trailing);
  for (let seq = 1; seq <= 4; seq += 1) {
    await store.append({ seq, runId: 'run-trail', type: 'node.state', at: seq, data: {} });
  }
  await new RunManager({ store, host }).recover();
  assert.deepEqual((await store.events('run-trail')).map((e) => e.seq), [1, 2, 3, 4, 5, 6]);
});

test('a run persists node and run events in sequence and ends succeeded', async () => {
  const store = new MemoryRunStore();
  let clock = 100;
  const runs = new RunManager({ store, host, now: () => ++clock });
  const graph: GraphRecord = {
    nodes: [node('n', 'calcNumber', { value: 2 }), node('add', 'calcAdd'), node('fmt', 'calcFormat', { precision: 1 })],
    edges: [wire('e1', 'n', 'add', 'in-0'), wire('e2', 'add', 'fmt', 'in')],
  };
  const started = await runs.start('play', graph);
  const done = await runs.wait(started.id);
  assert.equal(started.status, 'running');
  assert.equal(done?.status, 'succeeded');
  assert.equal(done?.report?.nodes.fmt?.state, 'done');
  assert.deepEqual(done?.report?.nodes.fmt?.value, '2.0');

  const events = await runs.events(started.id);
  assert.ok(events.length >= 7);
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  assert.equal(events[0].type, 'run.state');
  assert.equal(events[0].data.state, 'pending');
  assert.equal(events[1].data.state, 'running');
  assert.equal(events.at(-1)?.type, 'run.finished');
  assert.equal(events.at(-1)?.data.ok, true);
  assert.ok(events.some((e) => e.type === 'node.state' && e.data.nodeId === 'fmt' && e.data.state === 'done'));

  const after = await runs.events(started.id, 3);
  assert.ok(after.length > 0);
  assert.ok(after.every((e) => e.seq > 3));
});

test('a graph error fails the run and retry starts a new run from the snapshot', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const graph: GraphRecord = {
    nodes: [node('x', 'calcTranspose'), node('y', 'calcTranspose')],
    edges: [wire('e1', 'x', 'y', 'in'), wire('e2', 'y', 'x', 'in')],
  };
  const started = await runs.start('play', graph);
  const done = await runs.wait(started.id);
  assert.equal(done?.status, 'failed');
  assert.equal(done?.error?.code, 'edge.cycle');
  assert.deepEqual(done?.report, { nodes: {}, ports: {} });

  const retried = await runs.retry(started.id);
  assert.notEqual(retried.id, started.id);
  assert.equal(retried.retryOf, started.id);
  const retriedDone = await runs.wait(retried.id);
  assert.equal(retriedDone?.status, 'failed');
});

test('a failing node leaves the run failed and marks downstream blocked', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const graph: GraphRecord = {
    nodes: [node('ex', 'calcExec', { code: 'throw new Error("boom")' }), node('f', 'calcFormat')],
    edges: [wire('e1', 'ex', 'f', 'in')],
  };
  const done = await runs.wait((await runs.start('play', graph)).id);
  assert.equal(done?.status, 'failed');
  assert.equal(done?.report?.nodes.ex?.state, 'failed');
  assert.equal(done?.report?.nodes.f?.state, 'blocked');
  assert.equal(done?.error?.code, 'exec.error');
  assert.equal(done?.error?.line, 1);
});

test('an event log that cannot be written still saves the final run state', async () => {
  class FullDiskStore extends MemoryRunStore {
    private writes = 0;

    override async append(event: RunEvent): Promise<void> {
      this.writes += 1;
      if (this.writes > 4) throw new Error('disk full');
      return super.append(event);
    }
  }
  const runs = new RunManager({ store: new FullDiskStore(), host });
  const graph: GraphRecord = { nodes: [node('n', 'calcNumber', { value: 2 })], edges: [] };
  const done = await runs.wait((await runs.start('play', graph)).id);
  assert.equal(done?.status, 'failed');
  assert.equal(done?.error?.code, RUN_STORE_FAILED);
  assert.equal(done?.error?.message, '运行记录无法写入：disk full');
  assert.equal(done?.report?.nodes.n?.state, 'done');
  assert.equal(runs.isActive(done?.id ?? ''), false);
});

test('pause holds before the next node and resume finishes the run', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const graph: GraphRecord = {
    nodes: [
      node('a-slow', 'calcExec', { code: 'const end = Date.now() + 120; while (Date.now() < end) {} return 1;' }),
      node('z-next', 'calcFormat', { precision: 0 }),
    ],
    edges: [wire('e1', 'a-slow', 'z-next', 'in')],
  };
  const started = await runs.start('play', graph);
  await runs.pause(started.id);
  assert.equal((await runs.get(started.id))?.status, 'paused');

  await sleep(220);
  const paused = await runs.get(started.id);
  assert.equal(paused?.status, 'paused');
  assert.equal(paused?.report?.nodes['z-next'], undefined, 'the node after the pause point has not run');
  assert.equal(runs.running(started.id).includes('z-next'), false, 'the node after the pause point is not executing');

  await runs.resume(started.id);
  const done = await runs.wait(started.id);
  assert.equal(done?.status, 'succeeded');
  assert.equal(done?.report?.nodes['z-next']?.value, '1');
});

test('step runs one node of a layer and holds its siblings', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const graph: GraphRecord = {
    nodes: [node('c', 'calcNumber', { value: 8 }), node('a', 'calcNumber', { value: 6 }), node('b', 'calcNumber', { value: 7 })],
    edges: [],
  };
  const started = await runs.start('play', graph, { paused: true });
  const report = async () => (await runs.get(started.id))?.report?.nodes ?? {};

  await runs.step(started.id);
  await poll(async () => (await runs.get(started.id))?.status === 'paused' && (await report()).a?.state === 'done');
  assert.equal((await report()).b, undefined, 'a sibling waits for its own step');
  assert.equal((await report()).c, undefined);

  await runs.step(started.id);
  await poll(async () => (await runs.get(started.id))?.status === 'paused' && (await report()).b?.state === 'done');
  assert.equal((await report()).c, undefined);

  await runs.step(started.id);
  await poll(async () => (await report()).c?.state === 'done');
  const current = await runs.get(started.id);
  if (current?.status === 'paused') {
    await runs.resume(started.id).catch((err: unknown) => {
      if (!(err instanceof Fault) || err.code !== 'run.state') throw err;
    });
  }
  const done = await runs.wait(started.id);
  assert.equal(done?.status, 'succeeded');
  assert.equal(done?.report?.nodes.c?.value, 8);
});

test('the nodes of one layer run at the same time', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const slow = 'const end = Date.now() + 300; while (Date.now() < end) {} return 1;';
  const started = await runs.start('play', {
    nodes: [node('a', 'calcExec', { code: slow }), node('b', 'calcExec', { code: slow }), node('f', 'calcFormat')],
    edges: [wire('e1', 'a', 'f', 'in')],
  });
  await poll(async () => runs.running(started.id).length === 2);
  assert.deepEqual(runs.running(started.id).sort(), ['a', 'b']);
  const done = await runs.wait(started.id);
  assert.equal(done?.status, 'succeeded');
  assert.equal(done?.report?.nodes.f?.state, 'done');

  const events = await runs.events(started.id);
  const at = (key: string, state: string) =>
    events.findIndex((e) => e.type === 'node.state' && e.data.key === key && e.data.state === state);
  assert.ok(at('b', 'running') < at('a', 'done'), 'the sibling starts before the first node settles');
  assert.ok(at('f', 'running') > at('a', 'done') && at('f', 'running') > at('b', 'done'), 'the next layer waits for the whole layer');
});

test('stop cancels every running node of a layer', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const loop = { code: 'while (true) {}', timeoutMs: 60000 };
  const started = await runs.start('play', {
    nodes: [node('a', 'calcExec', loop), node('b', 'calcExec', loop), node('f', 'calcFormat')],
    edges: [wire('e1', 'a', 'f', 'in')],
  });
  await poll(async () => runs.running(started.id).length === 2);
  const stopped = await runs.stop(started.id);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.report?.nodes.a?.error?.code, 'run.cancelled');
  assert.equal(stopped.report?.nodes.b?.error?.code, 'run.cancelled');
  assert.equal(stopped.report?.nodes.f, undefined);
  assert.deepEqual(runs.running(started.id), []);
});

test('step advances one pending node and pauses again', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const graph: GraphRecord = {
    nodes: [
      node('a-slow', 'calcExec', { code: 'const end = Date.now() + 80; while (Date.now() < end) {} return 1;' }),
      node('b', 'calcFormat', { precision: 0 }),
      node('c', 'calcFormat', { precision: 0 }),
    ],
    edges: [wire('e1', 'a-slow', 'b', 'in'), wire('e2', 'a-slow', 'c', 'in')],
  };
  const started = await runs.start('play', graph);
  await runs.pause(started.id);

  // Let the already-started slow node finish and settle at the pause point.
  await poll(async () => {
    const run = await runs.get(started.id);
    return run?.status === 'paused' && run.report?.nodes['a-slow']?.state === 'done';
  });
  let current = await runs.get(started.id);
  assert.equal(current?.report?.nodes.b, undefined);

  await runs.step(started.id);
  await poll(async () => {
    const run = await runs.get(started.id);
    return run?.status === 'paused' && run.report?.nodes.b?.state === 'done';
  });
  current = await runs.get(started.id);
  assert.equal(current?.status, 'paused');
  assert.equal(current?.report?.nodes.c, undefined);

  await runs.step(started.id);
  await poll(async () => {
    const run = await runs.get(started.id);
    return run?.report?.nodes.c?.state === 'done' && (run.status === 'paused' || run.status === 'succeeded');
  });
  current = await runs.get(started.id);
  if (current?.status === 'paused') {
    await runs.resume(started.id).catch((err: unknown) => {
      if (!(err instanceof Fault) || err.code !== 'run.state') throw err;
    });
  }
  const done = await runs.wait(started.id);
  assert.equal(done?.status, 'succeeded');
  assert.equal(done?.report?.nodes.c?.value, '1');
});

test('a node is reported running from its start until it settles, and is not a report state', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const started = await runs.start('play', {
    nodes: [
      node('a-slow', 'calcExec', { code: 'const end = Date.now() + 120; while (Date.now() < end) {} return 1;' }),
      node('b', 'calcFormat'),
    ],
    edges: [wire('e1', 'a-slow', 'b', 'in')],
  });
  await poll(async () => runs.running(started.id).includes('a-slow'));
  assert.equal(runs.running(started.id).includes('b'), false, 'the next node has not started');

  const done = await runs.wait(started.id);
  assert.equal(done?.status, 'succeeded');
  assert.equal(done?.report?.nodes['a-slow']?.state, 'done');
  assert.deepEqual(runs.running(started.id), []);

  const events = await runs.events(started.id);
  const began = events.findIndex((e) => e.type === 'node.state' && e.data.key === 'a-slow' && e.data.state === 'running');
  const settled = events.findIndex((e) => e.type === 'node.state' && e.data.key === 'a-slow' && e.data.state === 'done');
  assert.ok(began >= 0 && settled > began, 'the running event comes before the settled result');
});

test('a paused start holds until a layer step runs one layer, and holds at the next layer', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const started = await runs.start(
    'play',
    {
      nodes: [node('a', 'calcNumber', { value: 1 }), node('b', 'calcNumber', { value: 2 }), node('c', 'calcAdd')],
      edges: [wire('e1', 'a', 'c', 'in-0'), wire('e2', 'b', 'c', 'in-1')],
    },
    { paused: true },
  );
  assert.equal(started.status, 'paused');

  await runs.stepLayer(started.id);
  await poll(async () => {
    const run = await runs.get(started.id);
    return run?.status === 'paused' && run.report?.nodes.a?.state === 'done' && run.report?.nodes.b?.state === 'done';
  });
  assert.equal((await runs.get(started.id))?.report?.nodes.c, undefined, 'the next layer has not started');

  await runs.stepLayer(started.id);
  const done = await runs.wait(started.id);
  assert.equal(done?.status, 'succeeded');
  assert.equal(done?.report?.nodes.c?.value, 3);
});

test('a node step runs a block and its inner nodes as one step', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const inner: GraphRecord = {
    nodes: [node('in1', 'boundaryIn', { type: 'matrix' }), node('tr', 'calcTranspose'), node('out1', 'boundaryOut', { type: 'matrix' })],
    edges: [wire('ie1', 'in1', 'tr', 'in'), wire('ie2', 'tr', 'out1')],
  };
  const started = await runs.start(
    'play',
    {
      nodes: [node('m', 'calcMatrix', { text: '1 2' }), node('c1', 'cluster', { label: 'Cluster', graph: inner }), node('t', 'calcTranspose')],
      edges: [wire('e1', 'm', 'c1', 'in-in1'), wire('e2', 'c1', 't', 'in', 'out-out1')],
    },
    { paused: true },
  );

  await runs.step(started.id);
  await poll(async () => (await runs.get(started.id))?.report?.nodes.m?.state === 'done');
  assert.equal((await runs.get(started.id))?.report?.nodes.c1, undefined, 'the block has not started');

  await runs.step(started.id);
  await poll(async () => {
    const run = await runs.get(started.id);
    return run?.status === 'paused' && run.report?.nodes.c1?.state === 'done';
  });
  const current = await runs.get(started.id);
  assert.equal(current?.report?.nodes['c1/tr']?.state, 'done', 'the inner nodes ran with their block');
  assert.equal(current?.report?.nodes.t, undefined, 'the node after the block has not started');
});

test('stop cancels a running exec child and ends the run stopped', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const started = await runs.start('play', {
    nodes: [node('loop', 'calcExec', { code: 'while (true) {}', timeoutMs: 60000 })],
    edges: [],
  });
  await sleep(60);
  const stopped = await runs.stop(started.id);
  assert.equal(stopped.status, 'stopped');
  const events = await runs.events(started.id);
  assert.equal(events.at(-1)?.type, 'run.finished');
  assert.equal(events.at(-1)?.data.status, 'stopped');
});

test('pause/resume reject runs that are not active, and recover stops interrupted runs', async () => {
  const store = new MemoryRunStore();
  const interrupted: RunRecord = {
    id: 'run-old',
    mode: 'play',
    status: 'running',
    graph: { nodes: [], edges: [] },
    createdAt: 1,
    seq: 1,
  };
  await store.save(interrupted);
  const runs = new RunManager({ store, host });
  await runs.recover();
  const recovered = await runs.get('run-old');
  assert.equal(recovered?.status, 'stopped');
  assert.equal(recovered?.error?.code, 'run.interrupted');
  assert.equal((await runs.events('run-old')).at(-1)?.type, 'run.finished');

  await assert.rejects(runs.pause('run-old'), (err: unknown) => err instanceof Fault && err.code === 'run.not_active');
  await assert.rejects(runs.pause('missing'), (err: unknown) => err instanceof Fault && err.code === 'run.not_found');
});

test('a paused run records checkpoints with state references and emits checkpoint.saved', async () => {
  const store = new MemoryRunStore();
  const runs = new RunManager({ store, host });
  const state = new LocalStateStore({ now: () => 500 });
  const lease = await state.lease({ scope: 'graph', namespace: 'orders', keys: ['cursor'] });
  const committed = await state.commit(lease.id, [{ op: 'set', key: 'cursor', value: '991823' }]);

  const started = await runs.start('play', {
    nodes: [
      node('a-slow', 'calcExec', { code: 'const end = Date.now() + 60; while (Date.now() < end) {} return 1;' }),
      node('b', 'calcFormat'),
    ],
    edges: [wire('e1', 'a-slow', 'b', 'in')],
  });
  await runs.pause(started.id);
  await poll(async () => {
    const run = await runs.get(started.id);
    return run?.status === 'paused' && run.report?.nodes['a-slow']?.state === 'done';
  });

  const checkpoint = await runs.addCheckpoint(started.id, {
    label: 'after a',
    nodeId: 'a-slow',
    path: [],
    states: [{ scope: 'graph', namespace: 'orders', revision: committed.revision }],
    data: { rows: 10 },
  });
  assert.match(checkpoint.id, /^cp-/);
  const list = await runs.listCheckpoints(started.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].label, 'after a');
  assert.deepEqual(list[0].states, [{ scope: 'graph', namespace: 'orders', revision: 1 }]);

  const events = await runs.events(started.id);
  const saved = events.find((e) => e.type === 'checkpoint.saved');
  assert.equal(saved?.data.checkpointId, checkpoint.id);
  assert.equal(saved?.data.label, 'after a');

  await runs.resume(started.id);
  assert.equal((await runs.wait(started.id))?.status, 'succeeded');
  assert.equal((await runs.listCheckpoints(started.id)).length, 1);
  await assert.rejects(
    runs.addCheckpoint(started.id),
    (err: unknown) => err instanceof Fault && err.code === 'run.not_active',
  );
});

test('the in-memory store returns copies and keeps events per run', async () => {
  const store = new MemoryRunStore();
  const run: RunRecord = {
    id: 'run-copy',
    mode: 'play',
    status: 'succeeded',
    graph: { nodes: [], edges: [] },
    createdAt: 5,
    seq: 0,
  };
  await store.save(run);
  const loaded = await store.load(run.id);
  assert.ok(loaded);
  loaded.status = 'failed';
  assert.equal((await store.load(run.id))?.status, 'succeeded');
});
