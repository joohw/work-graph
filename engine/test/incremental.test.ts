import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allKinds } from '../../examples/kinds';
import {
  MemoryRunStore,
  RunManager,
  type ConnectorRequest,
  type ConnectorRuntime,
  type EdgeRecord,
  type GraphRecord,
  type Host,
  type NodeRecord,
} from '../index';

function node(id: string, type: string, data: Record<string, unknown> = {}): NodeRecord {
  return { id, type, position: { x: 0, y: 0 }, data };
}

function wire(id: string, source: string, target: string, targetHandle?: string | null, sourceHandle?: string | null): EdgeRecord {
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

test('baseRunId reuses clean upstream and sibling connector calls and full matrix values', async () => {
  const calls: string[] = [];
  const connector: ConnectorRuntime = {
    run: async (req: ConnectorRequest) => {
      const tag = String(req.data.url ?? '');
      calls.push(tag);
      return `resp:${tag}:${String(req.inputs[0] ?? '')}`;
    },
  };
  const host: Host = {
    kinds: allKinds(),
    readModule: (file) => {
      throw new Error(`no module ${file}`);
    },
    readWeights: (file) => {
      throw new Error(`no weights ${file}`);
    },
  };
  const runs = new RunManager({ store: new MemoryRunStore(), host, connector });

  const baseGraph: GraphRecord = {
    nodes: [
      node('src', 'calcText', { value: 'hello' }),
      node('upCall', 'httpRequest', { url: 'up' }),
      node('sideCall', 'httpRequest', { url: 'side' }),
      node('downExec', 'calcExec', { code: 'return inputs[0] + ":v1";' }),
      node('m1', 'calcMatrix', { text: '1 2; 3 4' }),
      node('m2', 'calcTranspose'),
    ],
    edges: [
      wire('e1', 'src', 'upCall', 'in-0'),
      wire('e2', 'src', 'sideCall', 'in-0'),
      wire('e3', 'upCall', 'downExec', 'in-0'),
      wire('e4', 'm1', 'm2', 'in'),
    ],
  };

  const first = await runs.wait((await runs.start('play', baseGraph)).id);
  assert.equal(first?.status, 'succeeded');
  assert.deepEqual(calls.sort(), ['side', 'up']);
  calls.length = 0;

  // Edit downExec and add m3 after m2: upCall, sideCall, m1 and m2 must all be reused (including full matrix m2 -> m3).
  const editedGraph: GraphRecord = {
    nodes: [
      ...baseGraph.nodes.map((n) =>
        n.id === 'downExec' ? node('downExec', 'calcExec', { code: 'return inputs[0] + ":v2";' }) : n,
      ),
      node('m3', 'calcTranspose'),
    ],
    edges: [...baseGraph.edges, wire('e5', 'm2', 'm3', 'in')],
  };

  const secondStart = await runs.start('play', editedGraph, { baseRunId: first!.id });
  assert.equal(secondStart.baseRunId, first!.id);
  const second = await runs.wait(secondStart.id);
  assert.equal(second?.status, 'succeeded');
  assert.deepEqual(calls, [], 'neither upstream nor side-branch HTTP connector re-ran');
  assert.equal(second?.report?.nodes.downExec?.value, 'resp:up:hello:v2');
  assert.equal(second?.report?.nodes.sideCall?.value, 'resp:side:hello');
  assert.deepEqual(second?.report?.nodes.m2?.value, [
    [1, 3],
    [2, 4],
  ]);
  assert.deepEqual(second?.report?.nodes.m3?.value, [
    [1, 2],
    [3, 4],
  ]);
  assert.equal(
    second?.report?.nodes.upCall?.elapsedMs,
    first?.report?.nodes.upCall?.elapsedMs,
    'a reused node keeps the time of the computation that produced its value',
  );
  assert.equal(typeof second?.report?.nodes.downExec?.elapsedMs, 'number');
  const secondEvents = await runs.events(secondStart.id);
  assert.equal(
    secondEvents.some((e) => e.type === 'node.state' && (e.data.key === 'upCall' || e.data.key === 'sideCall')),
    false,
    'reused nodes do not emit running or duplicate node.state events',
  );
});

test('subgraph AST snapshot penetrates shared graphRef modules and reuses inner connector calls across instances', async () => {
  const modules: Record<string, GraphRecord> = {
    'sub.wg.json': {
      nodes: [
        node('model', 'boundaryIn', { type: 'text' }),
        node('expected', 'boundaryIn', { type: 'text' }),
        node('call', 'httpRequest', { url: 'llm' }),
        node('score', 'calcExec', { code: 'return inputs[0] === inputs[1] ? 100 : 0;' }),
        node('answerOut', 'boundaryOut', { type: 'text' }),
        node('scoreOut', 'boundaryOut', { type: 'number' }),
      ],
      edges: [
        wire('se1', 'model', 'call', 'in-0'),
        wire('se2', 'call', 'answerOut', 'in'),
        wire('se3', 'call', 'score', 'in-0'),
        wire('se4', 'expected', 'score', 'in-1'),
        wire('se5', 'score', 'scoreOut', 'in'),
      ],
    },
  };

  const calls: string[] = [];
  const connector: ConnectorRuntime = {
    run: async (req: ConnectorRequest) => {
      const model = String(req.inputs[0] ?? '');
      calls.push(model);
      return `ans-${model}`;
    },
  };
  const host: Host = {
    kinds: allKinds(),
    readModule: (p) => {
      if (modules[p]) return modules[p];
      throw new Error(`missing ${p}`);
    },
    readWeights: () => ({}),
  };
  const runs = new RunManager({ store: new MemoryRunStore(), host, connector });

  const main: GraphRecord = {
    nodes: [
      node('exp', 'calcText', { value: 'ans-fast' }),
      node('m1', 'calcText', { value: 'fast' }),
      node('m2', 'calcText', { value: 'slow' }),
      node('b1', 'graphRef', { path: 'sub.wg.json' }),
      node('b2', 'graphRef', { path: 'sub.wg.json' }),
      node('keepAns', 'preview', { format: 'text' }),
      node('total', 'calcAdd'),
    ],
    edges: [
      wire('e1', 'm1', 'b1', 'in-model'),
      wire('e2', 'exp', 'b1', 'in-expected'),
      wire('e3', 'm2', 'b2', 'in-model'),
      wire('e4', 'exp', 'b2', 'in-expected'),
      wire('e5', 'b1', 'keepAns', 'in', 'out-answerOut'),
      wire('e6', 'b1', 'total', 'in-0', 'out-scoreOut'),
      wire('e7', 'b2', 'total', 'in-1', 'out-scoreOut'),
    ],
  };

  const run1 = await runs.wait((await runs.start('play', main)).id);
  assert.equal(run1?.status, 'succeeded');
  assert.equal(run1?.report?.nodes.total?.value, 100);
  assert.deepEqual(calls.sort(), ['fast', 'slow']);
  assert.ok(run1?.modules?.['sub.wg.json']);
  calls.length = 0;

  // Edit score inside sub.wg.json: both instances recompute score -> scoreOut -> total, but neither re-calls the LLM!
  modules['sub.wg.json'] = {
    ...modules['sub.wg.json'],
    nodes: modules['sub.wg.json'].nodes.map((n) =>
      n.id === 'score' ? node('score', 'calcExec', { code: 'return inputs[0] === inputs[1] ? 100 : 50;' }) : n,
    ),
  };
  const run2 = await runs.wait((await runs.start('play', main, { baseRunId: run1!.id })).id);
  assert.equal(run2?.status, 'succeeded');
  assert.deepEqual(calls, [], 'LLM HTTP connector inside both subgraph instances was reused');
  assert.equal(run2?.report?.nodes.total?.value, 150);
  assert.equal(run2?.report?.nodes.keepAns?.value, 'ans-fast');
});

test('stepping with baseRunId skips clean layers and keeps clean nodes settled while paused', async () => {
  const host: Host = {
    kinds: allKinds(),
    readModule: () => {
      throw new Error('no module');
    },
    readWeights: () => ({}),
  };
  const runs = new RunManager({ store: new MemoryRunStore(), host });
  const baseGraph: GraphRecord = {
    nodes: [
      node('a', 'calcNumber', { value: 10 }),
      node('b', 'calcFormat', { precision: 0 }),
      node('sideA', 'calcNumber', { value: 7 }),
      node('sideB', 'calcFormat', { precision: 1 }),
    ],
    edges: [wire('e1', 'a', 'b', 'in'), wire('e2', 'sideA', 'sideB', 'in')],
  };

  const first = await runs.wait((await runs.start('play', baseGraph)).id);
  assert.equal(first?.status, 'succeeded');

  // Edit only b (in layer 1): starting paused must already carry a, sideA and sideB in report, and 1 step finishes b.
  const nextGraph: GraphRecord = {
    ...baseGraph,
    nodes: baseGraph.nodes.map((n) => (n.id === 'b' ? node('b', 'calcFormat', { precision: 2 }) : n)),
  };
  const pausedStart = await runs.start('play', nextGraph, { paused: true, baseRunId: first!.id });
  const whilePaused = await runs.get(pausedStart.id);
  assert.equal(whilePaused?.status, 'paused');
  assert.equal(whilePaused?.report?.nodes.a?.value, 10);
  assert.equal(whilePaused?.report?.nodes.sideB?.value, '7.0', 'untouched later-layer branch is already seeded');
  assert.equal(whilePaused?.report?.nodes.b, undefined, 'dirty node waits for step');

  await runs.step(pausedStart.id);
  const finished = await runs.wait(pausedStart.id);
  assert.equal(finished?.status, 'succeeded');
  assert.equal(finished?.report?.nodes.b?.value, '10.00');
  assert.equal(finished?.report?.nodes.sideB?.value, '7.0');
});

test('missing or mode-mismatched baseRunId falls back to a full run, and unsettled/failed nodes re-run', async () => {
  let failOnce = true;
  const connector: ConnectorRuntime = {
    run: async (req: ConnectorRequest) => {
      if (req.data.url === 'flaky' && failOnce) {
        failOnce = false;
        throw new Error('temporary network error');
      }
      return `ok:${String(req.data.url)}`;
    },
  };
  const host: Host = {
    kinds: allKinds(),
    readModule: () => {
      throw new Error('no module');
    },
    readWeights: () => ({}),
  };
  const runs = new RunManager({ store: new MemoryRunStore(), host, connector });

  const graph: GraphRecord = {
    nodes: [node('stable', 'httpRequest', { url: 'stable' }), node('flaky', 'httpRequest', { url: 'flaky' })],
    edges: [],
  };

  const failedRun = await runs.wait((await runs.start('play', graph, { baseRunId: 'non-existent' })).id);
  assert.equal(failedRun?.baseRunId, undefined);
  assert.equal(failedRun?.status, 'failed');
  assert.equal(failedRun?.report?.nodes.stable?.state, 'done');
  assert.equal(failedRun?.report?.nodes.flaky?.state, 'failed');

  // Re-running with baseRunId reuses `stable` and re-executes `flaky` because `flaky` was not `done`.
  const recovered = await runs.wait((await runs.start('play', graph, { baseRunId: failedRun!.id })).id);
  assert.equal(recovered?.status, 'succeeded');
  assert.equal(recovered?.report?.nodes.stable?.value, 'ok:stable');
  assert.equal(recovered?.report?.nodes.flaky?.value, 'ok:flaky');
});
