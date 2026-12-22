import { allKinds } from '../../examples/kinds';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Fault,
  contextFor,
  runGraph,
  type ConnectorRequest,
  type ConnectorRuntime,
  type EdgeRecord,
  type GraphRecord,
  type Host,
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

function node(id: string, type: string, data: Record<string, unknown> = {}): NodeRecord {
  return { id, type, position: { x: 0, y: 0 }, data };
}

function wire(id: string, source: string, target: string, targetHandle?: string): EdgeRecord {
  return { id, source, target, sourceHandle: null, targetHandle: targetHandle ?? null };
}

function httpGraph(url = 'https://example.test/api'): GraphRecord {
  return {
    nodes: [
      node('n', 'calcNumber', { value: 7 }),
      node('f', 'calcFormat', { precision: 0, grouping: false }),
      node('req', 'httpRequest', { url, method: 'POST', timeoutMs: 1234 }),
    ],
    edges: [wire('e1', 'n', 'f', 'in'), wire('e2', 'f', 'req', 'in-0')],
  };
}

test('httpRequest is a connector kind that delegates to the runtime with its data and inputs', async () => {
  const calls: ConnectorRequest[] = [];
  const connector: ConnectorRuntime = {
    async run(request) {
      calls.push(request);
      return `reply:${request.inputs[0]}`;
    },
  };
  const report = await runGraph(httpGraph(), contextFor(host, undefined, { connector }), { mode: 'play' });
  assert.equal(report.nodes.req?.state, 'done');
  assert.equal(report.nodes.req?.value, 'reply:7');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'httpRequest');
  assert.equal(calls[0].driver, 'http');
  assert.equal(calls[0].operation, 'request');
  assert.equal(calls[0].timeoutMs, 1234);
  assert.deepEqual(calls[0].inputs, ['7']);
  assert.equal(calls[0].data.url, 'https://example.test/api');
  assert.equal(calls[0].retry?.maxAttempts, 3);
  assert.equal(calls[0].idempotency, 'key');
});

test('a connector node fails when no connector runtime is available', async () => {
  const report = await runGraph(httpGraph(), contextFor(host), { mode: 'play' });
  assert.equal(report.nodes.req?.state, 'failed');
  assert.equal(report.nodes.req?.error?.code, 'connector.unavailable');
});

test('a connector runtime error fails its node and blocks downstream nodes', async () => {
  const connector: ConnectorRuntime = {
    async run() {
      throw new Fault('connector.rate_limited', 'upstream limited');
    },
  };
  const graph: GraphRecord = {
    nodes: [
      node('req', 'httpRequest', { url: 'https://example.test' }),
      node('out', 'boundaryOut', { label: 'out', type: 'text' }),
    ],
    edges: [wire('e', 'req', 'out')],
  };
  const report = await runGraph(graph, contextFor(host, undefined, { connector }), { mode: 'play' });
  assert.equal(report.nodes.req?.state, 'failed');
  assert.equal(report.nodes.req?.error?.code, 'connector.rate_limited');
  assert.equal(report.nodes.out?.state, 'blocked');
  assert.deepEqual(report.nodes.out?.rootCause, { path: [], nodeId: 'req' });
});
