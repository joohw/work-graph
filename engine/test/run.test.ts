import { allKinds } from '../../examples/kinds';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Fault,
  MemoryRunStore,
  RunManager,
  contextFor,
  runGraph,
  type EdgeRecord,
  type GraphRecord,
  type Host,
  type KindSpec,
  type NodeRecord,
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
const ctx = contextFor(host);

function node(id: string, type: string, data: Record<string, unknown> = {}): NodeRecord {
  return { id, type, position: { x: 0, y: 0 }, data };
}

function wire(id: string, source: string, target: string, targetHandle?: string, sourceHandle?: string): EdgeRecord {
  return { id, source, target, sourceHandle: sourceHandle ?? null, targetHandle: targetHandle ?? null };
}

test('a failing exec node fails alone and blocks what depends on it', async () => {
  const graph: GraphRecord = {
    nodes: [
      node('n', 'calcNumber', { value: 1 }),
      node('ex', 'calcExec', { code: 'const x = 1;\nthrow new Error("boom");' }),
      node('f', 'calcFormat'),
    ],
    edges: [wire('e1', 'n', 'ex', 'in-0'), wire('e2', 'ex', 'f', 'in')],
  };
  const report = await runGraph(graph, ctx, { mode: 'play' });
  assert.equal(report.nodes.ex?.state, 'failed');
  assert.equal(report.nodes.ex?.error?.code, 'exec.error');
  assert.equal(report.nodes.ex?.error?.line, 2);
  assert.equal(report.nodes.f?.state, 'blocked');
  assert.deepEqual(report.nodes.f?.rootCause, { path: [], nodeId: 'ex' });
});

test('a test run binds test inputs to boundary inputs; a play run leaves them waiting', async () => {
  const graph: GraphRecord = {
    nodes: [
      node('t', 'calcTestInput', { value: 3, port: 'in1' }),
      node('in1', 'boundaryIn', { label: 'in', type: 'number' }),
      node('f', 'calcFormat', { precision: 1, grouping: false }),
      node('out', 'boundaryOut', { label: 'out', type: 'text' }),
    ],
    edges: [wire('e1', 'in1', 'f', 'in'), wire('e2', 'f', 'out')],
  };
  const tested = await runGraph(graph, ctx, { mode: 'test' });
  assert.equal(tested.nodes.out?.value, '3.0');
  assert.equal(tested.nodes.t?.value, 3);

  const played = await runGraph(graph, ctx, { mode: 'play' });
  assert.equal(played.nodes.in1?.state, 'waiting');
  assert.equal(played.nodes.out?.state, 'waiting');
  assert.equal(played.nodes.t, undefined);
});

test('a test input without a port fails, and the boundary input it should feed is reported missing', async () => {
  const graph: GraphRecord = {
    nodes: [node('t', 'calcTestInput', { value: 3, port: '' }), node('in1', 'boundaryIn', { type: 'number' })],
    edges: [],
  };
  const report = await runGraph(graph, ctx, { mode: 'test' });
  assert.equal(report.nodes.t?.error?.code, 'test.unbound');
  assert.equal(report.nodes.in1?.error?.code, 'test.missing_input');
});

test('a cycle that reaches a run is refused before anything runs', async () => {
  const graph: GraphRecord = {
    nodes: [node('x', 'calcTranspose'), node('y', 'calcTranspose')],
    edges: [wire('e1', 'x', 'y', 'in'), wire('e2', 'y', 'x', 'in')],
  };
  await assert.rejects(runGraph(graph, ctx, { mode: 'play' }), (err) => err instanceof Fault && err.code === 'edge.cycle');
});

test('a fixed input with no wire leaves its node waiting', async () => {
  const graph: GraphRecord = {
    nodes: [node('a', 'calcMatrix', { text: '1 0; 0 1' }), node('p', 'calcMatMul')],
    edges: [wire('e1', 'a', 'p', 'a')],
  };
  const report = await runGraph(graph, ctx, { mode: 'play' });
  assert.equal(report.nodes.p?.state, 'waiting');
  assert.equal(report.nodes.p?.value, undefined);
});

test('a failure inside a cluster names the inner node, and what is blocked outside carries the same cause', async () => {
  const inner = {
    nodes: [node('in1', 'boundaryIn', { type: 'matrix' }), node('f', 'calcFormat'), node('out1', 'boundaryOut', { type: 'any' })],
    edges: [wire('ie1', 'in1', 'f', 'in'), wire('ie2', 'f', 'out1')],
  };
  const graph: GraphRecord = {
    nodes: [node('m', 'calcMatrix', { text: '1 2' }), node('c1', 'cluster', { label: 'Cluster', graph: inner }), node('t', 'calcTranspose')],
    edges: [wire('e1', 'm', 'c1', 'in-in1'), wire('e2', 'c1', 't', 'in', 'out-out1')],
  };
  const report = await runGraph(graph, ctx, { mode: 'play' });
  const cause = { path: ['c1'], nodeId: 'f' };
  assert.equal(report.nodes['c1/f']?.error?.code, 'port.type_mismatch');
  assert.equal(report.nodes.c1?.state, 'failed');
  assert.deepEqual(report.nodes.c1?.rootCause, cause);
  assert.equal(report.nodes['c1/out1']?.state, 'blocked');
  assert.deepEqual(report.ports['c1:out1']?.rootCause, cause);
  assert.equal(report.nodes.t?.state, 'blocked');
  assert.deepEqual(report.nodes.t?.rootCause, cause);
  assert.deepEqual(report.nodes.t?.blockedBy, { path: ['c1'], nodeId: 'out1' });
});

test('a delay is placed on the run timeline without waiting for it', async () => {
  const graph: GraphRecord = {
    nodes: [node('n', 'calcNumber', { value: 4 }), node('d', 'calcDelay', { ms: 250 })],
    edges: [wire('e1', 'n', 'd', 'in')],
  };
  const report = await runGraph(graph, ctx, { mode: 'play' });
  assert.equal(report.nodes.d?.value, 4);
  assert.equal(report.nodes.d?.start, 0);
  assert.equal(report.nodes.d?.end, 250);
  assert.ok(
    (report.nodes.d?.elapsedMs ?? Infinity) < 250,
    'elapsedMs is the time the computation took, not the delay placed on the run timeline',
  );
});

const slowKind: KindSpec = {
  type: 'testSlow',
  label: '慢节点',
  role: 'compute',
  inputs: [],
  output: 'number',
  defaultData: {},
  compute: async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    return 1;
  },
};

test('a node result records how long its computation took, only for nodes that ran', async () => {
  const slowCtx = contextFor({ ...host, kinds: [...allKinds(), slowKind] });
  const graph: GraphRecord = {
    nodes: [
      node('slow', 'testSlow'),
      node('quick', 'calcNumber', { value: 2 }),
      node('missing', 'calcFormat'),
      node('boom', 'calcExec', { code: 'throw new Error("boom");' }),
      node('blocked', 'calcFormat'),
      node('later', 'calcFormat'),
      node('out', 'boundaryOut'),
    ],
    edges: [
      wire('e1', 'slow', 'later', 'in'),
      wire('e2', 'later', 'out', 'in'),
      wire('e3', 'boom', 'blocked', 'in'),
    ],
  };
  const report = await runGraph(graph, slowCtx, { mode: 'play' });
  const slow = report.nodes.slow?.elapsedMs ?? 0;
  assert.equal(report.nodes.slow?.state, 'done');
  assert.ok(slow >= 20, `the 30 ms computation should take at least 20 ms, got ${slow}`);
  assert.equal(typeof report.nodes.quick?.elapsedMs, 'number');
  assert.ok((report.nodes.quick?.elapsedMs ?? -1) >= 0);
  assert.equal(report.nodes.boom?.state, 'failed');
  assert.equal(typeof report.nodes.boom?.elapsedMs, 'number', 'a failed computation still records its time');
  assert.equal(report.nodes.missing?.state, 'waiting');
  assert.equal(report.nodes.missing?.elapsedMs, undefined);
  assert.equal(report.nodes.blocked?.state, 'blocked');
  assert.equal(report.nodes.blocked?.elapsedMs, undefined);
});

test('a block records its own elapsed time and its inner nodes keep theirs', async () => {
  const slowCtx = contextFor({ ...host, kinds: [...allKinds(), slowKind] });
  const inner: GraphRecord = {
    nodes: [node('slow', 'testSlow'), node('out1', 'boundaryOut', { type: 'number' })],
    edges: [wire('i1', 'slow', 'out1', 'in')],
  };
  const graph: GraphRecord = {
    nodes: [node('c1', 'cluster', { label: 'Cluster', graph: inner })],
    edges: [],
  };
  const report = await runGraph(graph, slowCtx, { mode: 'play' });
  assert.equal(report.nodes.c1?.state, 'done');
  const block = report.nodes.c1?.elapsedMs ?? 0;
  const innerSlow = report.nodes['c1/slow']?.elapsedMs ?? 0;
  assert.ok(block >= 20, `the block should span its inner computation, got ${block}`);
  assert.ok(innerSlow >= 20, `the inner node should keep its own time, got ${innerSlow}`);
});

test('a triggered run executes only the triggered node and its downstream branch', async () => {
  const calls: string[] = [];
  const spyKind: KindSpec = {
    type: 'testSpy',
    label: 'Spy',
    role: 'compute',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'text',
    defaultData: {},
    compute: (data, [v]) => {
      calls.push(`${String(data.tag)}:${String(v)}`);
      return `${String(data.tag)}=${String(v)}`;
    },
  };
  const spyCtx = contextFor({ ...host, kinds: [...allKinds(), spyKind] });
  const graph: GraphRecord = {
    nodes: [
      node('num1', 'calcNumber', { value: 7 }),
      node('static1', 'calcNumber', { value: 3 }),
      node('spyA', 'testSpy', { tag: 'A' }),
      node('hookB', 'triggerWebhook', { samplePayload: '{"b":1}' }),
      node('spyB', 'testSpy', { tag: 'B' }),
    ],
    edges: [
      wire('e1', 'num1', 'spyA', 'in'),
      wire('e2', 'hookB', 'spyB', 'in'),
    ],
  };

  // Triggering num1 runs only num1 -> spyA; hookB -> spyB stays waiting and never computes.
  const first = await runGraph(graph, spyCtx, { mode: 'play', trigger: { nodeId: 'num1' } });
  assert.deepEqual(calls, ['A:7']);
  assert.equal(first.nodes.num1?.value, 7);
  assert.equal(first.nodes.spyA?.value, 'A=7');
  assert.equal(first.nodes.hookB?.state, 'waiting');
  assert.equal(first.nodes.spyB?.state, 'waiting');
  assert.equal(first.nodes.static1?.state, 'waiting');

  // Reusing `first` when hookB fires updates only hookB -> spyB while preserving spyA without re-running it.
  calls.length = 0;
  const second = await runGraph(graph, spyCtx, {
    mode: 'play',
    trigger: { nodeId: 'hookB', payload: '{"ok":true}' },
    base: {
      report: first,
      dirty: { nodes: new Set(['hookB', 'spyB']), ports: new Set(['hookB:out', 'spyB:out']) },
    },
  });
  assert.deepEqual(calls, ['B:{"ok":true}']);
  assert.equal(second.nodes.spyA?.value, 'A=7');
  assert.equal(second.nodes.hookB?.value, '{"ok":true}');
  assert.equal(second.nodes.spyB?.value, 'B={"ok":true}');
});

test('triggerExit requests exit when reached and respects onlyTruthy', async () => {
  const alwaysGraph: GraphRecord = {
    nodes: [node('n', 'calcNumber', { value: 0 }), node('exit', 'triggerExit', { onlyTruthy: false })],
    edges: [wire('e1', 'n', 'exit', 'in')],
  };
  const alwaysReport = await runGraph(alwaysGraph, ctx, { mode: 'play' });
  assert.equal(alwaysReport.nodes.exit?.state, 'done');
  assert.equal(alwaysReport.nodes.exit?.value, 0);
  assert.equal(alwaysReport.exitRequested, true);

  const falsyGraph: GraphRecord = {
    nodes: [node('n', 'calcText', { value: 'false' }), node('exit', 'triggerExit', { onlyTruthy: true })],
    edges: [wire('e1', 'n', 'exit', 'in')],
  };
  const falsyReport = await runGraph(falsyGraph, ctx, { mode: 'play' });
  assert.equal(falsyReport.nodes.exit?.state, 'done');
  assert.equal(falsyReport.exitRequested, undefined);

  const truthyGraph: GraphRecord = {
    nodes: [node('n', 'calcText', { value: 'done' }), node('exit', 'triggerExit', { onlyTruthy: true })],
    edges: [wire('e1', 'n', 'exit', 'in')],
  };
  const truthyReport = await runGraph(truthyGraph, ctx, { mode: 'play' });
  assert.equal(truthyReport.nodes.exit?.state, 'done');
  assert.equal(truthyReport.exitRequested, true);
});

test('RunManager session reuses settled nodes across passes and retries only failed downstream branches', async () => {
  let upstreamCount = 0;
  let flakyAttempt = 0;
  const upKind: KindSpec = {
    type: 'testUp',
    label: 'Up',
    role: 'compute',
    inputs: [{ id: 'in', type: 'number' }],
    output: 'number',
    defaultData: {},
    compute: (_data, [v]) => {
      upstreamCount += 1;
      return Number(v) * 2;
    },
  };
  const flakyKind: KindSpec = {
    type: 'testFlaky',
    label: 'Flaky',
    role: 'compute',
    inputs: [{ id: 'in', type: 'number' }],
    output: 'number',
    defaultData: {},
    compute: (_data, [v]) => {
      flakyAttempt += 1;
      if (flakyAttempt === 1) throw new Error('transient error');
      return Number(v) + 1;
    },
  };
  const customHost: Host = { ...host, kinds: [...allKinds(), upKind, flakyKind] };
  const runs = new RunManager({ store: new MemoryRunStore(), host: customHost });
  const graph: GraphRecord = {
    nodes: [
      node('n1', 'calcNumber', { value: 5 }),
      node('up', 'testUp'),
      node('flaky', 'testFlaky'),
    ],
    edges: [wire('e1', 'n1', 'up', 'in'), wire('e2', 'up', 'flaky', 'in')],
  };

  const session = await runs.startSession('play', graph);
  assert.equal(session.status, 'running');
  assert.equal(runs.isActive(session.id), true);
  assert.equal(runs.hasPass(session.id), false);

  // First pass fails at `flaky`, keeping session open and recording `up` as done.
  const firstPass = await runs.dispatchInSession(session.id, graph, { trigger: { nodeId: 'n1' } });
  const afterFirst = await firstPass.done;
  assert.equal(upstreamCount, 1);
  assert.equal(afterFirst.status, 'running');
  assert.equal(afterFirst.report?.nodes.up?.value, 10);
  assert.equal(afterFirst.report?.nodes.flaky?.state, 'failed');

  // Retrying failed nodes reuses `up` without recomputing it and finishes `flaky`.
  const retryPass = await runs.dispatchInSession(session.id, graph, { retryFailed: true });
  const afterRetry = await retryPass.done;
  assert.equal(upstreamCount, 1, 'upstream settled node must not rerun during retry');
  assert.equal(afterRetry.report?.nodes.flaky?.state, 'done');
  assert.equal(afterRetry.report?.nodes.flaky?.value, 11);

  const finalized = await runs.finishSession(session.id);
  assert.equal(finalized.status, 'succeeded');
  assert.ok(finalized.endedAt !== undefined);
  assert.equal(runs.isActive(session.id), false);
});
